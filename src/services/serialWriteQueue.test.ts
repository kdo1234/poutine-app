import { describe, expect, it, vi } from "vitest";
import { enqueueSerialWrite } from "./serialWriteQueue";

describe("enqueueSerialWrite", () => {
  it("reports a failed task and keeps the tail resolved, so nothing is left unhandled", async () => {
    const onError = vi.fn();
    const failure = new Error("Vault API is unavailable.");
    const tail = enqueueSerialWrite(
      Promise.resolve(),
      async () => {
        throw failure;
      },
      onError,
    );
    await expect(tail).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledWith(failure);
  });

  it("runs each task after the one before it, also after a failure", async () => {
    const order: string[] = [];
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let tail = enqueueSerialWrite(
      Promise.resolve(),
      async () => {
        await blocked;
        order.push("first");
        throw new Error("first failed");
      },
      () => order.push("reported"),
    );
    tail = enqueueSerialWrite(
      tail,
      async () => {
        order.push("second");
      },
      () => order.push("unexpected"),
    );
    await Promise.resolve();
    expect(order).toEqual([]);
    release();
    await tail;
    expect(order).toEqual(["first", "reported", "second"]);
  });
});
