---------------------- MODULE RuntimeAdmission ----------------------
EXTENDS Naturals
CONSTANT Legacy
VARIABLES phase, aborted, failed, finishes
vars == <<phase, aborted, failed, finishes>>
Init == /\ phase = "idle" /\ aborted = FALSE /\ failed = FALSE /\ finishes = 0
Start == /\ phase = "idle" /\ phase' = "starting"
         /\ UNCHANGED <<aborted, failed, finishes>>
SetupReturns == /\ phase = "starting" /\ phase' = "started"
                /\ failed' \in BOOLEAN /\ UNCHANGED <<aborted, finishes>>
Abort == /\ ~aborted /\ aborted' = TRUE /\ UNCHANGED <<phase, failed, finishes>>
Finish == /\ phase = "started" \/ (Legacy /\ phase = "starting")
          /\ phase' = "finishing" /\ finishes' = finishes + 1
          /\ UNCHANGED <<aborted, failed>>
CleanupReturns == /\ phase = "finishing" /\ phase' = "closed"
                  /\ UNCHANGED <<aborted, failed, finishes>>
CanRun == /\ IF Legacy THEN phase # "idle" ELSE phase = "started"
          /\ ~aborted /\ ~failed
Quiescent == /\ phase = "closed" /\ UNCHANGED vars
Next == Start \/ SetupReturns \/ Abort \/ Finish \/ CleanupReturns \/ Quiescent
Spec == Init /\ [][Next]_vars
Admission == CanRun => (phase = "started" /\ finishes = 0)
FinishOnce == finishes <= 1
=====================================================================
