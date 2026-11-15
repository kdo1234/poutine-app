"""Pydantic AI agent wired to the Poutine bridge.

- `BridgeModel` proxies every model request over the bridge's `run_model`
  method, so provider SDKs and API keys never enter this process.
- Tools come from the shared manifest (shared/contracts/sandbox-agent-tools.json,
  sent in the task spec): bridge tools are thin wrappers over bridge calls
  (the app owns validation, quotas and vault access); sidecar tools
  (run_python, tools.py) run here inside the sandbox.

pydantic-ai is imported here (not in runner.py) so protocol/bridge stay
importable without it and the runner can fail with a structured result event
when the dependency is missing.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable

import functools
import inspect

from pydantic_ai import Agent, ModelRetry, Tool
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    RetryPromptPart,
    SystemPromptPart,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models import Model, ModelRequestParameters
from pydantic_ai.settings import ModelSettings
from pydantic_ai.usage import RequestUsage

from .bridge import BridgeClient
from .protocol import BridgeError, event_text_delta, event_tool_use
from .tools import SIDECAR_TOOLS

EmitEvent = Callable[[dict[str, Any]], None]

DEFAULT_SYSTEM_PROMPT = (
    "You are a Poutine workspace agent running in an isolated sandbox with no "
    "network. You reach the user's vault only through your tools: search and "
    "read any object, list objects by kind, and schema-validated writes "
    "(create, patch, delete, append to a note). Use run_python for "
    "calculations, data analysis and charts (numpy, pandas, matplotlib, "
    "python-dateutil); pass it data you fetched with the vault tools, and "
    "save files it wrote (e.g. a chart PNG) as sources with attach_file. All changes of "
    "a run become one commit the user can revert. Keep answers concise and "
    "factual; when you change objects, list exactly what you changed."
)


def _part_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    try:
        return json.dumps(content, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        return str(content)


def messages_to_wire(messages: list[ModelMessage]) -> list[dict[str, Any]]:
    """Flatten pydantic-ai message history into the bridge run_model shape."""
    wire: list[dict[str, Any]] = []
    for message in messages:
        if isinstance(message, ModelResponse):
            text = "".join(part.content for part in message.parts if isinstance(part, TextPart))
            tool_calls = [
                {"id": part.tool_call_id, "name": part.tool_name, "input": part.args_as_dict()}
                for part in message.parts
                if isinstance(part, ToolCallPart)
            ]
            entry: dict[str, Any] = {"role": "assistant", "content": text}
            if tool_calls:
                entry["toolCalls"] = tool_calls
            wire.append(entry)
            continue
        if not isinstance(message, ModelRequest):
            continue
        for part in message.parts:
            if isinstance(part, SystemPromptPart):
                wire.append({"role": "system", "content": _part_text(part.content)})
            elif isinstance(part, UserPromptPart):
                wire.append({"role": "user", "content": _part_text(part.content)})
            elif isinstance(part, ToolReturnPart):
                wire.append({
                    "role": "tool",
                    "toolCallId": part.tool_call_id,
                    "toolName": part.tool_name,
                    "content": _part_text(part.content),
                })
            elif isinstance(part, RetryPromptPart):
                # A retry for a tool call (bad arguments, tool error) is that
                # call's result: keep the tool_use/tool_result pairing intact.
                if part.tool_name and part.tool_call_id:
                    wire.append({
                        "role": "tool",
                        "toolCallId": part.tool_call_id,
                        "toolName": part.tool_name,
                        "content": _part_text(part.model_response()),
                    })
                else:
                    wire.append({"role": "user", "content": _part_text(part.model_response())})
        if message.instructions:
            wire.insert(0, {"role": "system", "content": message.instructions})
    return wire


class BridgeModel(Model):
    """Routes pydantic-ai model requests through the bridge's run_model proxy."""

    def __init__(
        self,
        bridge: BridgeClient,
        emit: EmitEvent,
        session_id: str,
        model_hint: dict[str, Any] | None = None,
    ):
        super().__init__()
        self._bridge = bridge
        self._emit = emit
        self._session_id = session_id
        self._model_hint = model_hint or {}

    @property
    def model_name(self) -> str:
        return str(self._model_hint.get("model") or "poutine-bridge")

    @property
    def system(self) -> str:
        return "poutine-sandbox-bridge"

    async def request(
        self,
        messages: list[ModelMessage],
        model_settings: ModelSettings | None,
        model_request_parameters: ModelRequestParameters,
    ) -> ModelResponse:
        params: dict[str, Any] = {"messages": messages_to_wire(messages)}
        tools = [
            {
                "name": tool.name,
                "description": tool.description or "",
                "inputSchema": tool.parameters_json_schema,
            }
            for tool in model_request_parameters.function_tools
        ]
        if tools:
            params["tools"] = tools
        if self._model_hint:
            params["model"] = self._model_hint
        result = self._bridge.request("run_model", params) or {}
        text = str(result.get("text") or "")
        if text:
            self._emit(event_text_delta(self._session_id, text))
        parts: list[TextPart | ToolCallPart] = []
        if text:
            parts.append(TextPart(content=text))
        for call in result.get("toolCalls") or []:
            name = str(call.get("name") or "")
            if not name:
                continue
            tool_input = unwrap_tool_arguments(name, call.get("input") if isinstance(call.get("input"), dict) else {})
            self._emit(event_tool_use(self._session_id, name, tool_input))
            parts.append(ToolCallPart(
                tool_name=name,
                args=tool_input,
                tool_call_id=str(call.get("id") or f"call_{len(parts)}"),
            ))
        usage = result.get("usage") or {}
        return ModelResponse(
            parts=parts or [TextPart(content="")],
            usage=RequestUsage(
                input_tokens=int(usage.get("inputTokens") or 0),
                output_tokens=int(usage.get("outputTokens") or 0),
            ),
            model_name=self.model_name,
        )


def unwrap_tool_arguments(name: str, tool_input: dict[str, Any]) -> dict[str, Any]:
    """Some small models wrap a call's arguments in an OpenAI-style envelope
    ({"function"|"name": <this tool>, "arguments": {...}}); use the inner arguments."""
    inner = tool_input.get("arguments")
    wrapper = tool_input.get("function", tool_input.get("name"))
    if isinstance(inner, dict) and wrapper == name and set(tool_input) <= {"function", "name", "arguments"}:
        return inner
    return tool_input


def retry_on_bad_arguments(name: str, function: Callable[..., Any]) -> Callable[..., Any]:
    """Arguments the tool does not accept go back to the model as a retry (it can
    fix the call) instead of raising out of the agent loop and ending the run."""
    signature = inspect.signature(function)

    @functools.wraps(function)
    def call(**arguments: Any) -> Any:
        try:
            signature.bind(**arguments)
        except TypeError as error:
            unexpected = sorted(set(arguments) - set(signature.parameters))
            missing = [key for key, parameter in signature.parameters.items()
                       if parameter.default is inspect.Parameter.empty and key not in arguments]
            problems = [f"unexpected {', '.join(unexpected)}"] if unexpected else []
            problems += [f"missing {', '.join(missing)}"] if missing else []
            raise ModelRetry(
                f"Invalid arguments for {name}: {'; '.join(problems) or error}. It takes: {', '.join(signature.parameters)}."
            ) from error
        return function(**arguments)

    return call


def build_tools(bridge: Any, tool_defs: list[dict[str, Any]], workdir: Path, max_source_bytes: int) -> list[Tool]:
    """Model-visible tools from the shared manifest (sent in the task spec).

    Bridge tools become bridge calls; the app validates their arguments and
    rejections come back as tool results (`{"error": ...}`) so the model can
    react instead of the run crashing. Sidecar tools run here, inside the
    sandbox. A sidecar tool this package does not implement is refused.
    """

    def bridge_tool(name: str):
        def call(**arguments: Any) -> Any:
            try:
                return bridge.request(name, arguments)
            except BridgeError as error:
                return {"error": str(error), **({"code": error.code} if error.code else {})}

        return call

    tools: list[Tool] = []
    for definition in tool_defs:
        name = str(definition.get("name") or "")
        location = definition.get("runsIn")
        if location == "sidecar":
            factory = SIDECAR_TOOLS.get(name)
            if factory is None:
                raise BridgeError(f"The tool manifest names a sidecar tool this sidecar does not implement: {name!r}.")
            function = factory(workdir, bridge, max_source_bytes)
        elif location == "bridge":
            function = bridge_tool(name)
        else:
            raise BridgeError(f"Tool {name!r} has an unknown location {location!r}.")
        schema = definition.get("inputSchema") or {"type": "object", "properties": {}}
        properties = schema.get("properties") if isinstance(schema, dict) else None
        if isinstance(properties, dict) and "$include" in properties:
            raise BridgeError(
                f"Tool {name!r} still has an unresolved $include. Expand manifest schemas before the task spec."
            )
        tools.append(Tool.from_schema(
            retry_on_bad_arguments(name, function),
            name=name,
            description=str(definition.get("description") or ""),
            json_schema=schema,
        ))
    return tools


def history_messages(history: Any) -> list[ModelMessage]:
    """Earlier chat turns (task spec `history`) as pydantic-ai message history."""
    messages: list[ModelMessage] = []
    for entry in history if isinstance(history, list) else []:
        if not isinstance(entry, dict) or not isinstance(entry.get("content"), str):
            continue
        if entry.get("role") == "user":
            messages.append(ModelRequest(parts=[UserPromptPart(content=entry["content"])]))
        elif entry.get("role") == "assistant":
            messages.append(ModelResponse(parts=[TextPart(content=entry["content"])]))
    return messages


async def run_agent(
    bridge: BridgeClient,
    emit: EmitEvent,
    spec: dict[str, Any],
    session_id: str,
) -> tuple[str, int, int]:
    """Run one agent turn. Returns (output_text, input_tokens, output_tokens)."""
    model = BridgeModel(
        bridge,
        emit,
        session_id,
        model_hint=spec.get("model") if isinstance(spec.get("model"), dict) else None,
    )
    workdir = Path.cwd() / "work"
    workdir.mkdir(parents=True, exist_ok=True)
    tool_defs = spec.get("tools") if isinstance(spec.get("tools"), list) else []
    agent = Agent(
        model=model,
        system_prompt=str(spec.get("system") or DEFAULT_SYSTEM_PROMPT),
        tools=build_tools(bridge, tool_defs, workdir, int(spec["maxSourceBytes"])),
    )
    result = await agent.run(str(spec.get("prompt") or ""), message_history=history_messages(spec.get("history")) or None)
    usage = result.usage() if callable(result.usage) else result.usage
    output = result.output if isinstance(result.output, str) else _part_text(result.output)
    return output, int(usage.input_tokens or 0), int(usage.output_tokens or 0)
