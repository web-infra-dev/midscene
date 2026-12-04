-------------------------- MODULE TaskFlush --------------------------
EXTENDS Naturals, Sequences
CONSTANT Legacy
VARIABLES tasks, runner, pc, cursor, result
vars == <<tasks, runner, pc, cursor, result>>
Init == /\ tasks = << "pending" >> /\ runner = "pending" /\ pc = "idle"
        /\ cursor = 1 /\ result = 0
Flush == /\ pc = "idle" /\ cursor <= Len(tasks) /\ runner' = "running" /\ pc' = "initialSnapshot"
         /\ UNCHANGED <<tasks, cursor, result>>
SnapshotOk == /\ pc = "initialSnapshot" /\ pc' = "dispatch"
              /\ UNCHANGED <<tasks, runner, cursor, result>>
SnapshotError == /\ pc = "initialSnapshot" /\ pc' = "rejected"
                 /\ runner' = (IF Legacy THEN runner ELSE "error")
                 /\ tasks' = (IF Legacy THEN tasks ELSE [i \in DOMAIN tasks |-> "cancelled"])
                 /\ UNCHANGED <<cursor, result>>
Enqueue == /\ Len(tasks) < 2 /\ pc \in {"initialSnapshot","dispatch","return"}
          /\ tasks' = Append(tasks, "pending") /\ runner' = (IF pc = "return" THEN "pending" ELSE runner)
          /\ UNCHANGED <<pc, cursor, result>>
Dispatch == /\ pc = "dispatch" /\ cursor <= Len(tasks)
            /\ tasks' = [tasks EXCEPT ![cursor] = "finished"] /\ cursor' = cursor + 1
            /\ UNCHANGED <<runner, pc, result>>
Publish == /\ pc = "dispatch" /\ cursor > Len(tasks) /\ runner' = "completed"
           /\ pc' = "return" /\ UNCHANGED <<tasks, cursor, result>>
Return == /\ pc = "return" /\ pc' = "done"
          /\ result' = (IF Legacy /\ cursor <= Len(tasks) THEN cursor ELSE cursor - 1)
          /\ UNCHANGED <<tasks, runner, cursor>>
EmptyAppend == /\ pc \in {"return","done"} /\ runner = "completed"
               /\ runner' = (IF Legacy THEN "pending" ELSE runner)
               /\ UNCHANGED <<pc, tasks, result, cursor>>
TaskFailure == /\ pc = "dispatch" /\ cursor <= Len(tasks)
               /\ tasks' = [i \in DOMAIN tasks |-> IF i < cursor THEN tasks[i]
                              ELSE IF i = cursor THEN "failed" ELSE "cancelled"]
               /\ runner' = "error" /\ pc' = "rejected" /\ UNCHANGED <<cursor, result>>
Quiescent == /\ pc \in {"done", "rejected"} /\ UNCHANGED vars
Next == TaskFailure \/ EmptyAppend \/ Flush \/ SnapshotOk \/ SnapshotError \/ Enqueue \/ Dispatch \/ Publish \/ Return \/ Quiescent
Spec == Init /\ [][Next]_vars
PendingHasWork == runner = "pending" => (\E i \in DOMAIN tasks : tasks[i] = "pending")
Released == pc = "rejected" => runner # "running"
OwnOutput == pc = "done" => (result = cursor - 1 /\ tasks[result] = "finished")
======================================================================
