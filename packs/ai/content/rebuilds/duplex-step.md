+++
id = "duplex-step"
phase = 5
title = "Listen while talking"
pages = ["text-to-speech", "full-duplex-speech"]
hints = [
  "Speak only if the user's frame is silence (0) and words are left: `said < len(reply)`.",
  "Speaking: the text token is `reply[said]`, the audio token is 10 + that word, and `said` goes up by 1.",
  "Quiet: text PAD (0), audio SILENCE (0), and `said` stays put, so the next word waits for the pause.",
]
+++

From memory, write `duplex_step(heard, reply, said)`: one 80 ms frame of the full-duplex toy. `heard` is the user's audio token this frame (0 = quiet), `reply` the word ids the model means to say, `said` how many it has said. Word w sounds like audio token 10 + w; 0 means no word and no sound. Return `(text_tok, audio_tok, said)`.

```python
def duplex_step(heard, reply, said):
    # Return (text token, audio token, words said so far).
    pass
```
```python solution
def duplex_step(heard, reply, said):
    talk = heard == 0 and said < len(reply)
    word = reply[said] if talk else 0
    return word, 10 + word if talk else 0, said + int(talk)
```
```python test
import multimodal as mm

def run(reply, user):
    text, audio, said = [], [], 0
    for heard in user:
        out = duplex_step(heard, reply, said)
        assert out is not None, "return (text_tok, audio_tok, said)"
        t, a, said = out
        text.append(int(t)); audio.append(int(a))
    return text, audio, said

user = [7, 7, 0, 0, 0, 7, 7, 0, 0, 0]          # you talk, pause, cut in, stop
text, audio, said = run([1, 2, 3, 4, 5], user)
assert audio[5:7] == [0, 0], f"the user cuts in at frames 5-6: go quiet; got {audio}"
assert audio == [0, 0, 11, 12, 13, 0, 0, 14, 15, 0], \
    f"after the pause, carry on with the next word (4), not skip or repeat one; got {audio}"
assert text == [0, 0, 1, 2, 3, 0, 0, 4, 5, 0], f"the text row is the words themselves; got {text}"
assert said == 5, "all five words said"
assert run([1, 2], [7, 7, 7])[1] == [0, 0, 0], "the user never pauses: stay quiet"
assert run([3], [0, 0, 0])[:2] == ([3, 0, 0], [13, 0, 0]), "out of words: go quiet"
other = [0, 7, 0, 0, 7, 0, 7, 0, 0]
assert run([2, 1, 3, 4], other)[:2] == tuple(mm.duplex_generate([2, 1, 3, 4], other)[:2].tolist())
```
