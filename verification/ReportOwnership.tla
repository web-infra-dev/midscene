---------------------- MODULE ReportOwnership ----------------------
CONSTANT Legacy
VARIABLES io, ended, finished, contents, removed, lostForeign, lateCallback, writer
vars == <<io, ended, finished, contents, removed, lostForeign, lateCallback, writer>>
Init == /\ io = "new" /\ ended = FALSE /\ finished = FALSE /\ contents \in {"empty", "foreign"}
        /\ removed = FALSE /\ lostForeign = FALSE /\ lateCallback = FALSE /\ writer = FALSE
Run == /\ io = "new" /\ ~ended /\ io' = "opening"
       /\ UNCHANGED <<ended, finished, contents, removed, lostForeign, lateCallback, writer>>
Mkdir == /\ io = "opening" /\ io' = (IF contents = "empty" THEN "owned" ELSE "failed")
         /\ contents' = (IF io' = "owned" THEN "ours" ELSE contents)
         /\ lateCallback' = (Legacy /\ ended /\ io' = "owned")
         /\ UNCHANGED <<ended, finished, removed, lostForeign, writer>>
CreateWriter == /\ ~ended /\ ~writer
                /\ IF Legacy THEN io # "new" ELSE io = "owned"
                /\ writer' = TRUE /\ UNCHANGED <<io, ended, finished, contents, removed, lostForeign, lateCallback>>
End == /\ ~ended /\ ended' = TRUE
       /\ UNCHANGED <<io, finished, contents, removed, lostForeign, lateCallback, writer>>
Finish == /\ ended /\ ~finished /\ (Legacy \/ io \in {"new", "owned"})
          /\ finished' = TRUE
          /\ UNCHANGED <<io, ended, contents, removed, lostForeign, lateCallback, writer>>
PruneEmptySession == /\ finished /\ ~writer
                     /\ Legacy \/ (io = "owned" /\ ~removed)
                     /\ lostForeign' = (lostForeign \/ contents = "foreign")
                     /\ contents' = "empty" /\ removed' = TRUE
                     /\ UNCHANGED <<io, ended, finished, lateCallback, writer>>
ReusePath == /\ removed /\ contents = "empty" /\ contents' = "foreign"
             /\ UNCHANGED <<io, ended, finished, removed, lostForeign, lateCallback, writer>>
Next == Run \/ Mkdir \/ CreateWriter \/ End \/ Finish \/ PruneEmptySession \/ ReusePath
Spec == Init /\ [][Next]_vars
PreserveDirectory == ~lostForeign
CallbackAdmission == ~lateCallback
WriterAdmission == writer => io = "owned"
====================================================================
