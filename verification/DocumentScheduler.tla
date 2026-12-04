----------------------- MODULE DocumentScheduler -----------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Jobs, Workers, Retry
VARIABLES state, attempts, stopped, retired, badStart
vars == <<state, attempts, stopped, retired, badStart>>
Init == /\ state = [j \in 1..Jobs |-> "queued"]
        /\ attempts = [j \in 1..Jobs |-> 0] /\ stopped = FALSE
        /\ retired = 0 /\ badStart = FALSE
Active == {j \in 1..Jobs : state[j] \in {"running", "retry"}}
Queued == {j \in 1..Jobs : state[j] = "queued"}
Claim(j) == /\ ~stopped /\ j \in Queued /\ Cardinality(Active) + retired < Workers
            /\ \A k \in Queued : j <= k
            /\ state' = [state EXCEPT ![j] = "running"]
            /\ attempts' = [attempts EXCEPT ![j] = @ + 1]
            /\ badStart' = (badStart \/ stopped)
            /\ UNCHANGED <<stopped, retired>>
RetryJob(j) == /\ state[j] = "retry" /\ ~stopped
               /\ state' = [state EXCEPT ![j] = "running"]
               /\ attempts' = [attempts EXCEPT ![j] = @ + 1]
               /\ badStart' = (badStart \/ stopped)
               /\ UNCHANGED <<stopped, retired>>
Cutoff(j) == /\ state[j] = "retry" /\ stopped
             /\ state' = [state EXCEPT ![j] = "done"]
             /\ UNCHANGED <<stopped, attempts, badStart, retired>>
Settle(j, outcome) ==
    /\ state[j] = "running"
    /\ state' = [state EXCEPT ![j] = IF outcome = "failed" /\ attempts[j] <= Retry
                                     THEN "retry" ELSE "done"]
    /\ retired' = (IF outcome = "throw" THEN retired + 1 ELSE retired)
    /\ UNCHANGED <<attempts, stopped, badStart>>
Stop == /\ ~stopped /\ stopped' = TRUE /\ UNCHANGED <<attempts, state, badStart, retired>>
Quiescent == /\ Active = {} /\ (stopped \/ Queued = {} \/ retired = Workers) /\ UNCHANGED vars
Next == Stop \/ (\E j \in 1..Jobs : Claim(j) \/ RetryJob(j) \/ Cutoff(j)
                \/ (\E o \in {"success", "failed", "throw", "undefined"} : Settle(j, o))) \/ Quiescent
Spec == Init /\ [][Next]_vars
Capacity == Cardinality(Active) + retired <= Workers
RetryBound == \A j \in 1..Jobs : attempts[j] <= Retry + 1
StopsAdmission == ~badStart
=======================================================================
