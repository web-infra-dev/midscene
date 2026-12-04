------------------------ MODULE Registration ------------------------
EXTENDS Naturals, Sequences
CONSTANT Legacy
\* Two lifetimes of the same listener (or two consecutive YAML action signals).
VARIABLES issued, released, live
vars == <<issued, released, live>>
Init == issued = 0 /\ released = {} /\ live = <<>>
Add == /\ issued < 2 /\ issued' = issued + 1
       /\ live' = Append(live, issued') /\ UNCHANGED released
\* This projection checks non-overlapping registrations. A release handle can outlive its entry.
Drop(id) == /\ id \in 1..issued
            /\ released' = released \cup {id}
            /\ live' = IF Len(live) > 0 /\ (Legacy \/ live[1] = id)
                       THEN Tail(live) ELSE live
            /\ UNCHANGED issued
Next == (Len(live) = 0 /\ Add) \/ (\E id \in 1..issued : Drop(id))
Spec == Init /\ [][Next]_vars
RetainsActive == {live[i] : i \in 1..Len(live)} = (1..issued) \ released
=====================================================================
