------------------------ MODULE SingleFlight ------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Legacy
Callers == {1, 2}
VARIABLES pc, slot, source
vars == <<pc, slot, source>>
Init == /\ pc = [c \in Callers |-> "idle"] /\ slot = 0
        /\ source = [c \in Callers |-> 0]
Call(c) == /\ pc[c] = "idle"
           /\ pc' = [pc EXCEPT ![c] = (IF slot = 0 THEN "invoking" ELSE "joined")]
           /\ source' = [source EXCEPT ![c] = (IF slot = 0 THEN c ELSE slot)]
           /\ slot' = (IF ~Legacy /\ slot = 0 THEN c ELSE slot)
Publish(c) == /\ pc[c] = "invoking" /\ pc' = [pc EXCEPT ![c] = "waiting"]
              /\ slot' = c /\ UNCHANGED source
Settle(c) == /\ pc[c] = "waiting" /\ pc' = [pc EXCEPT ![c] = "settled"]
             /\ slot' = (IF slot = c THEN 0 ELSE slot) /\ UNCHANGED source
Return(c) == /\ pc[c] = "joined" /\ pc[source[c]] = "settled"
             /\ pc' = [pc EXCEPT ![c] = "returned"] /\ UNCHANGED <<slot, source>>
Next == \E c \in Callers : Call(c) \/ Publish(c) \/ Settle(c) \/ Return(c)
Spec == Init /\ [][Next]_vars
Exclusive == Cardinality({c \in Callers : pc[c] \in {"invoking", "waiting"}}) <= 1
=====================================================================
