-------------------------------- MODULE Raft --------------------------------
(***************************************************************************)
(* The model of crates/raft, written a second time for TLC.                *)
(*                                                                         *)
(* Each step, bound and removable rule has its counterpart in model.rs, so *)
(* both checkers must find the same number of distinct states and the same *)
(* shortest scenarios. The two texts share no code: a difference between   *)
(* the counts points to a mistake in one of them.                          *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS
    Server,         \* the servers, as model values
    Nobody,         \* the value of a vote that is still available
    MaxTerm, MaxCommands, MaxChanges, MaxAppends, MaxRestarts, MaxDuplicates,
    Struck,         \* names of the rules that no longer apply
    Sweep           \* whether to forget messages that have become useless

VARIABLES
    server,         \* the state of each server
    network,        \* the set of messages in flight
    chosen,         \* history: the first entry committed at each index
    commands,       \* client commands submitted so far
    changesLeft, appendsLeft, restartsLeft, duplicatesLeft

vars == <<server, network, chosen, commands,
          changesLeft, appendsLeft, restartsLeft, duplicatesLeft>>

Applies(rule) == rule \notin Struck

Max(a, b) == IF a > b THEN a ELSE b
Min(a, b) == IF a < b THEN a ELSE b

-----------------------------------------------------------------------------
(* Logs. Entries carry the term they were created in.                      *)

Client(n)  == [kind |-> "client", arg |-> n]
Remove(s)  == [kind |-> "remove", arg |-> s]
Entry(t, c) == [term |-> t, command |-> c]

TermAt(log, index) ==
    IF index \in 1..Len(log) THEN log[index].term ELSE 0

LastTerm(log) == TermAt(log, Len(log))

Truncate(log, length) == SubSeq(log, 1, Min(length, Len(log)))

(* The cluster as seen by a server holding this log.                       *)
Members(log) ==
    Server \ {s \in Server : \E i \in 1..Len(log) : log[i].command = Remove(s)}

(* More than half of the cluster, or half of it once the rule is struck.   *)
IsQuorum(set, members, rule) ==
    Cardinality(set \cap members)
        >= (Cardinality(members) \div 2) + (IF Applies(rule) THEN 1 ELSE 0)

-----------------------------------------------------------------------------
(* Messages.                                                               *)

RequestVote(from, to, term, log) ==
    [type |-> "RequestVote", from |-> from, to |-> to, term |-> term,
     lastIndex |-> Len(log), lastTerm |-> LastTerm(log)]

Vote(from, to, term) ==
    [type |-> "Vote", from |-> from, to |-> to, term |-> term]

Entries(from, to, v, previous, count) ==
    [type |-> "Append", from |-> from, to |-> to, term |-> v.term,
     previous |-> previous, previousTerm |-> TermAt(v.log, previous),
     entries |-> SubSeq(v.log, previous + 1, previous + count),
     commit |-> v.commit]

Ack(from, to, term, matched) ==
    [type |-> "Ack", from |-> from, to |-> to, term |-> term,
     matched |-> matched]

-----------------------------------------------------------------------------
(* What happens inside one server. These operators take and return the     *)
(* record describing it.                                                   *)

NoProgress == [s \in Server |-> 0]

WithRole(v, role) ==
    [v EXCEPT !.role = role, !.votes = {}, !.matched = NoProgress]

SeeHigherTerm(v, term) ==
    LET moved == [v EXCEPT !.term = term, !.vote = Nobody]
    IN  IF Applies("step-down") THEN WithRole(moved, "follower") ELSE moved

CountVotes(v) ==
    IF IsQuorum(v.votes, Members(v.log), "election-majority")
    THEN WithRole(v, "leader")
    ELSE v

(* The commit index of leader s after it looks at its progress table.      *)
Countable(s, v) ==
    {index \in (v.commit + 1)..Len(v.log) :
        /\ \/ v.log[index].term = v.term
           \/ ~Applies("commit-own-term")
        /\ IsQuorum({o \in Server : o = s \/ v.matched[o] >= index},
                    Members(v.log), "commit-majority")}

CountReplicas(s, v) ==
    LET found == Countable(s, v)
    IN  IF found = {}
        THEN v
        ELSE [v EXCEPT !.commit = CHOOSE i \in found : \A j \in found : i >= j]

(* Stores entries after index, keeping those already there when they agree. *)
RECURSIVE Store(_, _, _)
Store(log, index, entries) ==
    IF entries = <<>> THEN log
    ELSE LET at   == index + 1
             kept == IF /\ at <= Len(log)
                        /\ log[at].term = Head(entries).term
                     THEN log
                     ELSE Truncate(log, index) \o <<Head(entries)>>
         IN  Store(kept, at, Tail(entries))

-----------------------------------------------------------------------------
(* Receiving a message. Each operator gives the receiver's new record and  *)
(* the messages it sends.                                                  *)

ReceiveRequestVote(v, m) ==
    LET free     == v.vote \in {Nobody, m.from} \/ ~Applies("one-vote")
        upToDate == \/ m.lastTerm > LastTerm(v.log)
                    \/ /\ m.lastTerm = LastTerm(v.log)
                       /\ m.lastIndex >= Len(v.log)
                    \/ ~Applies("up-to-date")
    IN  IF m.term = v.term /\ free /\ upToDate
        THEN [to |-> [v EXCEPT !.vote = m.from],
              sent |-> {Vote(m.to, m.from, m.term)}]
        ELSE [to |-> v, sent |-> {}]

ReceiveVote(v, m) ==
    [to |-> IF v.role = "candidate" /\ v.term = m.term
            THEN CountVotes([v EXCEPT !.votes = @ \cup {m.from}])
            ELSE v,
     sent |-> {}]

ReceiveAppend(v, m) ==
    LET stale   == m.term < v.term
        ignored == \/ v.role = "leader"
                   \/ stale /\ Applies("refuse-stale")
        w       == IF /\ v.role = "candidate"
                      /\ ~stale
                      /\ Applies("candidate-yields")
                   THEN WithRole(v, "follower")
                   ELSE v
        matches == /\ m.previous <= Len(w.log)
                   /\ TermAt(w.log, m.previous) = m.previousTerm
        start   == Min(m.previous, Len(w.log))
        base    == IF Applies("keep-matching") THEN w.log
                   ELSE Truncate(w.log, start)
        log     == Store(base, start, m.entries)
        verified == m.previous + Len(m.entries)
        reach   == IF Applies("commit-verified")
                   THEN Min(Len(log), verified)
                   ELSE Len(log)
    IN  IF ignored THEN [to |-> v, sent |-> {}]
        ELSE IF ~matches /\ Applies("check-previous")
        THEN [to |-> w, sent |-> {}]
        ELSE [to |-> [w EXCEPT !.log = log,
                               !.commit = Max(@, Min(m.commit, reach))],
              sent |-> {Ack(m.to, m.from, v.term, verified)}]

ReceiveAck(v, m) ==
    [to |-> IF /\ v.role = "leader"
               /\ v.term = m.term
               /\ v.matched[m.from] < m.matched
            THEN CountReplicas(m.to, [v EXCEPT !.matched[m.from] = m.matched])
            ELSE v,
     sent |-> {}]

Receive(v, m) ==
    LET w == IF m.term > v.term THEN SeeHigherTerm(v, m.term) ELSE v
    IN  CASE m.type = "RequestVote" -> ReceiveRequestVote(w, m)
          [] m.type = "Vote"        -> ReceiveVote(w, m)
          [] m.type = "Append"      -> ReceiveAppend(w, m)
          [] m.type = "Ack"         -> ReceiveAck(w, m)

-----------------------------------------------------------------------------
(* Messages whose delivery can no longer change anything.                  *)

IsInert(m, v) ==
    \/ /\ m.term < v.term
       /\ \/ m.type # "Append"
          \/ Applies("refuse-stale")
    \/ /\ m.term = v.term
       /\ \/ /\ m.type = "RequestVote"
             /\ v.vote # Nobody
             /\ Applies("one-vote")
          \/ /\ m.type = "Vote"
             /\ \/ v.role # "candidate"
                \/ m.from \in v.votes
          \/ /\ m.type = "Ack"
             /\ \/ v.role = "follower"
                \/ v.role = "leader" /\ v.matched[m.from] >= m.matched

(* Every step ends here: server s becomes v, the entries that v has newly  *)
(* committed are recorded, and useless messages leave the network.         *)
Settle(s, v, messages) ==
    LET led   == IF v.role = "leader" THEN {v.term} ELSE {}
        after == [server EXCEPT ![s] = [v EXCEPT !.reigns = @ \cup led]]
        terms == restartsLeft' = 0 \/ Applies("persist-vote")
    IN  /\ server' = after
        /\ chosen' = [i \in DOMAIN chosen |->
                IF /\ i \in (server[s].commit + 1)..v.commit
                   /\ chosen[i] = <<>>
                THEN <<[entry |-> v.log[i], term |-> v.term]>>
                ELSE chosen[i]]
        /\ network' = IF Sweep /\ terms
                      THEN {m \in messages : ~IsInert(m, after[m.to])}
                      ELSE messages

-----------------------------------------------------------------------------
(* The steps.                                                              *)

Init ==
    /\ server = [s \in Server |->
            [role |-> "follower", term |-> 0, vote |-> Nobody, commit |-> 0,
             log |-> <<>>, votes |-> {}, matched |-> NoProgress,
             reigns |-> {}]]
    /\ network = {}
    /\ chosen = [i \in 1..(MaxCommands + MaxChanges) |-> <<>>]
    /\ commands = 0
    /\ changesLeft = MaxChanges
    /\ appendsLeft = MaxAppends
    /\ restartsLeft = MaxRestarts
    /\ duplicatesLeft = MaxDuplicates

Timeout(s) ==
    LET v == server[s]
        w == [WithRole(v, "candidate")
                EXCEPT !.term = @ + 1, !.vote = s, !.votes = {s}]
    IN  /\ v.role # "leader"
        /\ v.term < MaxTerm
        /\ UNCHANGED <<commands, changesLeft, appendsLeft, restartsLeft,
                       duplicatesLeft>>
        /\ Settle(s, CountVotes(w), network \cup
                {RequestVote(s, o, w.term, w.log) :
                    o \in Members(w.log) \ {s}})

Deliver(m) ==
    LET result == Receive(server[m.to], m)
    IN  /\ UNCHANGED <<commands, changesLeft, appendsLeft, restartsLeft>>
        /\ \/ /\ UNCHANGED duplicatesLeft
              /\ Settle(m.to, result.to, (network \ {m}) \cup result.sent)
           \/ /\ duplicatesLeft > 0
              /\ duplicatesLeft' = duplicatesLeft - 1
              /\ Settle(m.to, result.to, network \cup result.sent)

SubmitCommand(s) ==
    LET v == server[s]
    IN  /\ v.role = "leader"
        /\ commands < MaxCommands
        /\ commands' = commands + 1
        /\ UNCHANGED <<changesLeft, appendsLeft, restartsLeft, duplicatesLeft>>
        /\ Settle(s, CountReplicas(s, [v EXCEPT !.log =
                @ \o <<Entry(v.term, Client(commands + 1))>>]), network)

ChangeMembership(s, removed) ==
    LET v == server[s]
        settled == \A i \in (v.commit + 1)..Len(v.log) :
                        v.log[i].command.kind = "client"
        established == \E i \in 1..v.commit : TermAt(v.log, i) = v.term
        allowed == /\ settled \/ ~Applies("one-change")
                   /\ established \/ ~Applies("change-own-term")
    IN  /\ v.role = "leader"
        /\ changesLeft > 0
        \* TLC would take the disjunctions as separate branches of the action
        \* and generate the same step several times. An IF is evaluated once.
        /\ removed \in IF allowed THEN Members(v.log) \ {s} ELSE {}
        /\ changesLeft' = changesLeft - 1
        /\ UNCHANGED <<commands, appendsLeft, restartsLeft, duplicatesLeft>>
        /\ Settle(s, CountReplicas(s, [v EXCEPT !.log =
                @ \o <<Entry(v.term, Remove(removed))>>]), network)

SendAppend(s, to) ==
    LET v == server[s]
    IN  /\ v.role = "leader"
        /\ appendsLeft > 0
        /\ to \in Members(v.log) \ {s}
        /\ appendsLeft' = appendsLeft - 1
        /\ UNCHANGED <<commands, changesLeft, restartsLeft, duplicatesLeft>>
        /\ \E previous \in 0..Len(v.log) :
           \E count \in 0..(Len(v.log) - previous) :
                Settle(s, v, network \cup
                    {Entries(s, to, v, previous, count)})

Refusal(s, by) ==
    LET v == server[s]
    IN  /\ v.role # "follower"
        /\ by \in Members(v.log)
        /\ server[by].term > v.term
        /\ UNCHANGED <<commands, changesLeft, appendsLeft, restartsLeft,
                       duplicatesLeft>>
        /\ Settle(s, SeeHigherTerm(v, server[by].term), network)

Restart(s) ==
    LET v == [WithRole(server[s], "follower") EXCEPT !.commit = 0]
        w == IF Applies("persist-vote") THEN v
             ELSE [v EXCEPT !.term = 0, !.vote = Nobody]
        x == IF Applies("persist-log") THEN w ELSE [w EXCEPT !.log = <<>>]
    IN  /\ restartsLeft > 0
        /\ restartsLeft' = restartsLeft - 1
        /\ UNCHANGED <<commands, changesLeft, appendsLeft, duplicatesLeft>>
        /\ Settle(s, x, network)

Next ==
    \/ \E m \in network : Deliver(m)
    \/ \E s \in Server :
        \/ Timeout(s)
        \/ SubmitCommand(s)
        \/ Restart(s)
        \/ \E o \in Server :
            \/ ChangeMembership(s, o)
            \/ SendAppend(s, o)
            \/ Refusal(s, o)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* The guarantees of figure 3 of the paper.                                *)

ElectionSafety ==
    \A s, t \in Server :
        s # t => server[s].reigns \cap server[t].reigns = {}

LogMatching ==
    \A s, t \in Server :
        LET a == server[s].log
            b == server[t].log
        IN  \A i \in 1..Min(Len(a), Len(b)) :
                a[i].term = b[i].term => SubSeq(a, 1, i) = SubSeq(b, 1, i)

LeaderCompleteness ==
    \A s \in Server :
        LET v == server[s]
        IN  v.role = "leader" =>
            \A i \in DOMAIN chosen :
                (chosen[i] # <<>> /\ chosen[i][1].term < v.term) =>
                    i <= Len(v.log) /\ v.log[i] = chosen[i][1].entry

LeaderAppendOnlyStep ==
    \A s \in Server :
        LET old == server[s]
            new == server'[s]
        IN  (old.role = "leader" /\ new.role = "leader" /\ old.term = new.term)
                => /\ Len(old.log) <= Len(new.log)
                   /\ SubSeq(new.log, 1, Len(old.log)) = old.log

StateMachineSafetyStep ==
    \A s \in Server :
        \A i \in (server[s].commit + 1)..server'[s].commit :
            chosen'[i][1].entry = server'[s].log[i]

LeaderAppendOnly   == [][LeaderAppendOnlyStep]_vars
StateMachineSafety == [][StateMachineSafetyStep]_vars

Symmetry == Permutations(Server)
=============================================================================
