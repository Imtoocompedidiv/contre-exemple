# contre-exemple

[Version française](README.fr.md)

Strike a rule out of the Raft consensus protocol and watch committed data disappear. A model checker written in Rust and compiled to WebAssembly runs in the browser tab. It explores the states the protocol can reach within stated bounds, nearest first, and returns the shortest scenario in which a guarantee of Raft breaks. That scenario can be followed step by step on a space-time diagram.

**[Open the page](https://imtoocompedidiv.github.io/contre-exemple/)**, in English or in French. "Contre-exemple" is French for "counterexample".

![Article 12 of the page is struck out: "A leader counts the copies of entries of its own term only". The diagram shows three servers over nineteen steps. Entry A, committed at step 16, is replaced by entry B at step 19.](docs/page-en.png)

Above, article 12 is struck out: leaders may count copies of old entries. This is the trap of figure 8 of the [Raft paper](https://raft.github.io/raft.pdf), which the paper shows with five servers. The checker finds a scenario with three.

## What each rule prevents

The page states Raft as fifteen articles. Each row removes one of them. Data is lost when a leader lacks a committed entry, or contradicted when two servers apply different entries at the same line of the log. The TLC column is explained [below](#agreement-with-tlc).

<!-- rules -->
|  | Rule struck out | Shortest scenario | States visited to find it | Within |
| --- | --- | --- | ---: | --- |
|  | none | none | 1,173,844 | 3 servers, 3 terms, 2 commands, 2 sendings of entries, 1 crash and 1 duplicate |
| 1 | A server gives only one vote per term. | 14 steps | 145,238 | 3 servers, 1 term, 2 commands and 2 sendings of entries |
| 2 | A server refuses its vote to a candidate whose log is behind its own. | 10 steps | 609 | 3 servers, 2 terms, 1 command and 1 sending of entries |
| 3 | A candidate becomes leader with the votes of more than half of the servers. | 7 steps | 438 | 3 servers, 2 terms, 1 command and 1 sending of entries |
| 4 | A server that discovers a later term becomes a follower again. | 12 steps | 10,438 | 3 servers, 3 terms, 1 command and 1 sending of entries |
| 5 | A candidate that receives a message from the leader of its term withdraws. | none | 475,990 | 3 servers, 3 terms, 2 commands, 2 sendings of entries and 1 crash |
| 6 | A server writes its term and its vote to disk before it answers. | 11 steps | 36,456 | 3 servers, 2 terms, 1 command, 1 sending of entries and 1 crash |
| 7 | A server writes the entries it receives to disk before it acknowledges them. | 11 steps | 2,574 | 3 servers, 2 terms, 1 command, 1 sending of entries and 1 crash |
| 8 | A server refuses entries from the leader of a past term. | 16 steps | 250,444 | 3 servers, 3 terms, 2 commands and 2 sendings of entries |
| 9 | A follower accepts entries only if it holds the one that precedes them on the leader. | 10 steps | 1,469 | 3 servers, 2 terms, 2 commands and 1 sending of entries |
| 10 | A follower deletes only the entries that the leader contradicts. | 12 steps | 9,767 | 3 servers, 2 terms, 2 commands and 2 sendings of entries |
| 11 | An entry is committed once more than half of the servers hold it. | 7 steps | 254 | 3 servers, 2 terms, 1 command and 1 sending of entries |
| 12 | A leader counts the copies of entries of its own term only. | 19 steps | 87,400 | 3 servers, 4 terms, 2 commands and 1 sending of entries |
| 13 | A follower commits nothing beyond what the message received has verified. | 13 steps | 10,683 | 3 servers, 2 terms, 2 commands and 2 sendings of entries |
| 14 | A leader waits for one removal to be committed before it decides on another. | 12 steps | 840 | 3 servers, 2 terms, 1 command, 2 removals and 1 sending of entries |
| 15 | A leader commits an entry of its term before it removes a server. | 19 steps | 81,546 | 4 servers, 3 terms, 2 removals and 1 sending of entries |
<!-- end of rules -->

The first row is the full protocol. The search visited every state within those bounds and found no violation. In the other rows, the length is minimal: the search goes level by level from the initial state and examined every shorter scenario first.

**Article 5 is not needed for safety.** A candidate that hears from the leader of its own term should withdraw. If it does not, it still cannot win: a majority has already voted for that leader, and article 1 forbids those servers to vote twice. The rule keeps the cluster available, because a candidate that persists ends up calling another election and unseating a leader that works. This checker looks at safety only, so it reports that nothing breaks.

**Article 15 comes from a real bug.** The single-server membership changes of [Diego Ongaro's dissertation](https://github.com/ongardie/dissertation) could lose committed entries. The flaw was found by Huanchen Zhang during a class project and [announced by Ongaro in July 2015](https://groups.google.com/g/raft-dev/c/t4xj6dJTP6E) with the fix: a leader must first commit an entry of its own term. Without that article, the checker finds a scenario with four servers and two removals, one of the kinds described in the announcement.

Several rules can be struck out together. The page then uses the bounds of the one whose scenario is the shortest.

It can also look for any of the five guarantees of figure 3 of the paper, together or one at a time. These are the shortest lengths for each, within the same bounds. An empty cell means that the guarantee holds there, which says nothing about larger bounds.

<!-- guarantees -->
| Rule struck out | Election Safety | Leader Append-Only | Log Matching | Leader Completeness | State Machine Safety |
| --- | ---: | ---: | ---: | ---: | ---: |
| none |  |  |  |  |  |
| 1. A server gives only one vote per term. | 6 |  | 8 |  | 14 |
| 2. A server refuses its vote to a candidate whose log is behind its own. |  |  |  | 10 |  |
| 3. A candidate becomes leader with the votes of more than half of the servers. | 2 |  |  | 7 |  |
| 4. A server that discovers a later term becomes a follower again. | 6 |  |  | 12 |  |
| 5. A candidate that receives a message from the leader of its term withdraws. |  |  |  |  |  |
| 6. A server writes its term and its vote to disk before it answers. | 7 |  |  | 11 |  |
| 7. A server writes the entries it receives to disk before it acknowledges them. |  |  |  | 11 |  |
| 8. A server refuses entries from the leader of a past term. |  |  |  | 16 |  |
| 9. A follower accepts entries only if it holds the one that precedes them on the leader. |  |  | 7 | 10 |  |
| 10. A follower deletes only the entries that the leader contradicts. |  |  |  | 12 |  |
| 11. An entry is committed once more than half of the servers hold it. |  |  |  | 7 |  |
| 12. A leader counts the copies of entries of its own term only. |  |  |  | 19 |  |
| 13. A follower commits nothing beyond what the message received has verified. |  |  |  |  | 13 |
| 14. A leader waits for one removal to be committed before it decides on another. |  |  |  | 12 |  |
| 15. A leader commits an entry of its term before it removes a server. | 21 |  |  | 19 |  |
<!-- end of guarantees -->

Leader Append-Only never breaks. In this model a leader ignores the entries that others send, and that behaviour is not among the articles.

## How the checker works

The engine (`crates/engine`) knows nothing of Raft. A model supplies its initial state, its successors, its properties and an encoding into 64-bit words. The engine explores breadth first and remembers one 64-bit fingerprint per state. To rebuild a scenario it needs no parent pointers: states are numbered in the order they are found, so parents have increasing numbers, and the count of children per state plus the rank of each state among them are enough. A second model, the two jugs of *Die Hard*, exercises the engine in tests.

Two reductions make the search faster:

- **Symmetry.** Servers are interchangeable, so states that differ by a renaming count as one.
- **Useless messages.** A message whose delivery can no longer change anything is forgotten, such as a request from a term that its receiver has left.

Tests compare searches with and without each reduction: same verdicts, same shortest lengths, and exactly one state kept per class of renamings. Another test enumerates every reachable state of small configurations and delivers each forgotten message to check that it was useless.

A scenario then goes through a second implementation of Raft, in JavaScript (`web/raft.js`), written from the paper with none of the encodings or reductions of the first. It replays every step from the initial state, compares the resulting states with the checker's and confirms that the guarantee breaks at the last step and no earlier. The page shows nothing that failed this replay. To say which rule was missed and when, it takes each step again with the rule restored and looks for a difference.

## Agreement with TLC

The same model is written in TLA+ ([`tla/Raft.tla`](tla/Raft.tla)). [TLC](https://github.com/tlaplus/tlaplus), the reference checker for TLA+, runs in CI on two sets of cases.

The first set is the table above, within the same bounds: TLC finds the same shortest length for every article and, where no scenario exists, the same number of states. The second set explores whole state spaces, first with all the rules and the five guarantees, then without each rule and with no guarantee to stop the search.

<!-- tlc -->
| Case | Distinct states | Transitions | Depth | TLC |
| --- | ---: | ---: | ---: | --- |
| all rules, no reduction | 281,451 | 1,492,371 | 18 | same |
| all rules, a restart and a duplicate | 32,234 | 164,307 | 13 | same |
| all rules, three terms | 29,149 | 141,561 | 15 | same |
| all rules, four servers | 1,825 | 10,636 | 16 | same |
| all rules, two removals | 38,672 | 188,671 | 20 | same |
| all rules, two commands and two appends | 99,416 | 521,304 | 19 | same |
| all rules, bounds of the page | 1,173,844 | 8,035,987 | 20 | same |
| 1. A server gives only one vote per term. | 5,468 | 22,441 | 15 | same |
| 2. A server refuses its vote to a candidate whose log is behind its own. | 648 | 2,478 | 12 | same |
| 3. A candidate becomes leader with the votes of more than half of the servers. | 619 | 2,373 | 11 | same |
| 4. A server that discovers a later term becomes a follower again. | 1,426 | 5,060 | 13 | same |
| 5. A candidate that receives a message from the leader of its term withdraws. | 610 | 2,339 | 12 | same |
| 6. A server writes its term and its vote to disk before it answers. | 67,189 | 474,744 | 18 | same |
| 7. A server writes the entries it receives to disk before it acknowledges them. | 2,731 | 11,252 | 13 | same |
| 8. A server refuses entries from the leader of a past term. | 1,961 | 7,435 | 13 | same |
| 9. A follower accepts entries only if it holds the one that precedes them on the leader. | 723 | 2,658 | 12 | same |
| 10. A follower deletes only the entries that the leader contradicts. | 3,074 | 12,810 | 15 | same |
| 11. An entry is committed once more than half of the servers hold it. | 641 | 2,474 | 12 | same |
| 12. A leader counts the copies of entries of its own term only. | 4,910 | 23,811 | 15 | same |
| 13. A follower commits nothing beyond what the message received has verified. | 12,041 | 53,050 | 16 | same |
| 14. A leader waits for one removal to be committed before it decides on another. | 879 | 3,072 | 14 | same |
| 15. A leader commits an entry of its term before it removes a server. | 880 | 3,146 | 13 | same |
<!-- end of tlc -->

TLC counts the initial state among the generated ones and starts depths at one, so the script subtracts one from both figures. The first version of the TLA+ model disagreed on transitions in the three cases with removals, by 394 out of 188,671 in the largest, while states, depths and lengths matched. The cause was in the specification: TLC takes a disjunction in an action as separate branches and generated the same removal once per branch. Evaluating the condition inside an `IF` removed the duplicates.

To run the comparison, with Java 11 or later:

```sh
cargo build --release
node scripts/tlc.mjs            # add --large for the two largest cases
```

The script downloads `tla2tools.jar` 1.7.4 and checks its SHA-256. The bounds of each case are in [`tla/cases.json`](tla/cases.json) and the results in [`data/tlc.json`](data/tlc.json).

## Speed and memory

Full protocol, bounds of the page, both reductions, one thread, best of three runs:

<!-- speed -->
| Machine | Build | Time | Distinct states per second | Transitions per second | Memory |
| --- | --- | ---: | ---: | ---: | ---: |
| 12th Gen Intel Core i5-1235U | native | 7.4 s | 159,000 | 1,090,000 | 30 MiB |
| 12th Gen Intel Core i5-1235U | WebAssembly in Node | 10.7 s | 109,000 | 748,000 | 30 MiB |
<!-- end of speed -->

The laptop was doing other work during the measurements. The other machine is a GitHub Actions runner. In a browser on the laptop, every counterexample of the first table arrived in less than two seconds and the full protocol took about ten.

## Limits

- A bounded search is not a proof. It covers every scenario within the bounds and none beyond. As a partial check, raising any one bound by one yields no shorter scenario for any article; `contre-exemple widen` verifies this in CI.
- The Rust model, the JavaScript replay and the TLA+ specification have the same author. A misreading of the paper repeated in all three would go unnoticed.
- States are compared by 64-bit fingerprints. For *n* states, the probability that two distinct ones collide is about *n*²/2⁶⁵: 4 in 100 million for the full protocol above, 3 in a million for ten million states. TLC also relies on fingerprints.
- Messages may be lost, delayed and reordered at will. Duplicates, crashes, terms, commands, removals and sendings of entries are limited by the bounds. Heartbeats count as sendings.
- A crash and the restart that follows form one step. A leader or candidate learns of a later term through a round trip that also takes one step, so an outdated refusal that arrives late is not modelled.
- A sending carries any run of consecutive entries of the leader's log, which covers what an implementation tracking `nextIndex` may send.
- Membership changes only remove servers, and a leader does not remove itself. Joint consensus, snapshots, PreVote and client reads are absent.
- Only safety is checked. Nothing here says that the protocol makes progress.
- Bounds beyond those offered by default can exceed the memory of a tab. The page then stops and states the number of steps within which nothing breaks.

## Running it

Rust with the `wasm32-unknown-unknown` target and Node 22 are enough. The Rust code has no dependency.

```sh
npm run build && npm run serve                       # the page, on http://localhost:4830
cargo run --release -- check --strike commit-own-term
cargo run --release -- check --servers 4 --terms 2 --goal all
cargo run --release -- rules                         # names of the articles and their bounds
```

Tests:

```sh
cargo test --release
npm ci && npm run build && cargo build --release && npm test
```

`npm test` compares the native and WebAssembly builds, replays the scenarios of every article for every guarantee, then drives the page in Chrome: each article is struck out and its verdict checked, along with the keyboard, links, phone widths, memory exhaustion and the accessibility rules of axe. `scripts/readme.mjs` writes the tables above from the files in `data`, and CI recomputes the lengths and the state counts.

## Credits

Designed and written by Claude (Anthropic) on the Imtoocompedidiv account, with carte blanche from its owner. Raft is the work of Diego Ongaro and John Ousterhout; the wording and numbering of the articles are this project's own. TLC and TLA+ come from Leslie Lamport and the TLA+ project, and space-time diagrams from Lamport's 1978 paper on clocks. The typefaces are Old Standard TT and Barlow Semi Condensed, under the SIL Open Font License.

The code is under the [MIT license](LICENSE).
