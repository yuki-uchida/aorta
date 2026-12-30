# The records behind the TURN benchmark

What [benchmark-turn.md](../../benchmark-turn.md) says comes from these files. Everything ran on 29 and 30 December 2026 on one Windows computer.

| File | What it holds |
| --- | --- |
| `trials.jsonl` | Every trial of the first session, one line each: ours after each change up to `49cb7a4`, and all versions of the others |
| `trials_again.jsonl` | The second session: ours before and after the last fix, `e28fe52`, and the newest version of each of the others |
| [attempts-turn.tsv](../attempts-turn.tsv) | What was tried, with the numbers before and after, and what was dropped |

`node tools/bench/table.mjs docs/benchmark/turn/trials.jsonl` prints the medians and the ranges again. What the checks printed is [with the WebRTC records](../webrtc/README.md), because the server is part of the same library.

## How it was checked

- **The work was done.** The load program checks every packet that comes through, in both directions, and counts what got lost and what came twice.
- **Processor time** is counted as [for the WebRTC benchmark](../webrtc/README.md), and disturbed trials were made again in the same way.
- **Three of our older versions** (`4b42102`, `b970ef9` and `855e004`) had no program yet. Their numbers are from the program of `a488103` and the one function of `29f7585` that it calls, on top of the library of that commit.
- **The others had a fair chance.** Where one failed, we looked for the reason. coturn refuses a port for a second after a relay on it has ended. webrtc-rs stopped when one client went away, which a setting of the socket prevents. node-turn doesn't sign its answer to a ChannelBind, so it failed in all work with channels, and we didn't make the client accept that.

## Is it safe?

A TURN server passes on what strangers send, so it has its own tests in `lib/rtc/turn_server_tests.blood`:

- It relays to nobody without a password.
- Unless it was told to, it reaches no private address and nothing on its own computer but the relays of others. It knows its own addresses only from `--address` and `--public-address`. A computer with another public address has to protect that one with a firewall.
- Whatever a stranger can fill has a limit: relays, permissions, channels, connections, and the work of one turn.
- Bytes that are damaged or cut never trap.
- A stranger who floods it over TCP doesn't keep the clients out. We measured that, see number 3 in the list of what was tried.
- Chrome and our own caller reach each other through it over UDP and TCP (`tools/e2e/turn.test.mjs`).

Reviewers who had not written it read the code. They were models of two vendors, in several rounds, and one round was about safety alone. They found that silent TCP connections could keep everybody else out, that a client could reach services on the server's own computer, and that a relay of ours behind a NAT could get a relay of its own. All three are fixed.

What it lacks for the open internet is in [the report](../../benchmark-turn.md).
