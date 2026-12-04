------------------------- MODULE ScopeCleanup -------------------------
EXTENDS Naturals, FiniteSets
\* One resource, two accepted operations, two registered disposers, one owner.
Ops == {1,2}
VARIABLES phase, pending, requested, stack, released, published
vars == <<phase, pending, requested, stack, released, published>>
Init == /\ phase = "open" /\ pending = {} /\ requested = {}
        /\ stack = 2 /\ released = {} /\ published = "none"
Admit(i) == /\ phase = "open" /\ i \notin requested
            /\ pending' = pending \cup {i} /\ requested' = requested \cup {i}
            /\ UNCHANGED <<phase, stack, released, published>>
Settle(i) == /\ i \in pending /\ pending' = pending \ {i}
             /\ UNCHANGED <<phase, requested, stack, released, published>>
Close == /\ phase = "open" /\ phase' = "drain"
         /\ UNCHANGED <<pending, requested, stack, released, published>>
Drained == /\ phase = "drain" /\ pending = {} /\ phase' = "cleanup"
           /\ UNCHANGED <<pending, requested, stack, released, published>>
GraceExpired == /\ phase \in {"drain","cleanup"} /\ published = "none"
                /\ published' = "partial" /\ UNCHANGED <<phase, pending, requested, stack, released>>
Dispose == /\ phase = "cleanup" /\ stack > 0 /\ released' = released \cup {stack}
           /\ stack' = stack - 1 /\ UNCHANGED <<phase, pending, requested, published>>
Finish == /\ phase = "cleanup" /\ stack = 0 /\ phase' = "done"
          /\ published' = (IF published = "none" THEN "complete" ELSE published)
          /\ UNCHANGED <<pending, requested, stack, released>>
Quiescent == /\ phase = "done" /\ UNCHANGED vars
Next == Close \/ Drained \/ GraceExpired \/ Dispose \/ Finish \/ (\E i \in Ops : Admit(i) \/ Settle(i)) \/ Quiescent
Spec == Init /\ [][Next]_vars
IdleBeforeDispose == released # {} => pending = {}
ReverseOrder == 1 \in released => 2 \in released
Cutoff == published = "complete" => (phase = "done" /\ released = {1,2})
ImmutableCutoff == [](published = "partial" => [](published = "partial"))
======================================================================
