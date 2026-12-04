------------------------- MODULE RecorderTimers -------------------------
EXTENDS Naturals
CONSTANT Legacy
VARIABLES epoch, active, queued, stale
vars == <<epoch, active, queued, stale>>
Init == /\ epoch = 0 /\ active = FALSE /\ queued = {} /\ stale = FALSE
Start == /\ ~active /\ epoch < 2 /\ epoch' = epoch + 1 /\ active' = TRUE
         /\ queued' = queued \cup {epoch'} /\ UNCHANGED stale
Stop == /\ active /\ active' = FALSE /\ queued' = (IF Legacy THEN queued ELSE {})
        /\ UNCHANGED <<epoch, stale>>
Navigation(e) == /\ e \in queued /\ queued' = queued \ {e}
                 /\ stale' = (stale \/ ~active \/ epoch # e)
                 /\ UNCHANGED <<epoch, active>>
Next == Start \/ Stop \/ (\E e \in 1..2 : Navigation(e))
Spec == Init /\ [][Next]_vars
OnlyCurrentRecording == ~stale
========================================================================
