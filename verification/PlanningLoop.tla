--------------------------- MODULE PlanningLoop ---------------------------
EXTENDS Naturals
CONSTANTS Limit, Legacy
VARIABLES phase, round, more, failedBatch, errors, aborted
vars == <<phase, round, more, failedBatch, errors, aborted>>
Init == /\ phase = "plan" /\ round = 0 /\ errors = 0
        /\ more = FALSE /\ failedBatch = FALSE /\ aborted = FALSE
Plan == /\ phase = "plan" /\ ~aborted
        /\ phase' \in {"act", "replan", "failed"}
        /\ more' \in BOOLEAN /\ failedBatch' = FALSE
        /\ UNCHANGED <<round, errors, aborted>>
\* A delegated plan skips dispatch. Conversion, parsing and readiness errors terminate.
Batch(outcome) ==
    /\ phase = "act"
    /\ failedBatch' = (outcome # "ok")
    /\ errors' = (IF outcome = "error" THEN errors + 1 ELSE errors)
    /\ phase' = (IF aborted \/ outcome = "fatal" \/ errors' > 5 THEN "failed"
                 ELSE IF more THEN "replan"
                 ELSE IF ~Legacy /\ failedBatch' THEN "failed" ELSE "done")
    /\ UNCHANGED <<round, more, aborted>>
Replan == /\ phase = "replan" /\ round' = round + 1
          /\ phase' = (IF round' > Limit \/ aborted THEN "failed" ELSE "plan")
          /\ UNCHANGED <<more, failedBatch, errors, aborted>>
ObserveAbort == /\ phase = "plan" /\ aborted /\ phase' = "failed"
                /\ UNCHANGED <<round, more, failedBatch, errors, aborted>>
Progress == Plan \/ Replan \/ ObserveAbort \/ (\E o \in {"ok","error","fatal"} : Batch(o))
Abort == /\ ~aborted /\ aborted' = TRUE /\ UNCHANGED <<phase, round, more, failedBatch, errors>>
Quiescent == /\ phase \in {"done", "failed"} /\ UNCHANGED vars
Next == Progress \/ Abort \/ Quiescent
Spec == Init /\ [][Next]_vars /\ WF_vars(Progress)
FinalBatchSucceeded == phase = "done" => ~failedBatch
Bounded == round <= Limit + 1
Terminates == <>(phase \in {"done","failed"})
===========================================================================
