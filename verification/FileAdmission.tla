--------------------------- MODULE FileAdmission ---------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Projects, Files, MaxProjects, MaxFiles, LocalLimit
P == 1..Projects
F == P \X (1..Files)
VARIABLES project, file, occupied, live, stopped, lateAdmission
vars == <<project, file, occupied, live, stopped, lateAdmission>>
Init == /\ project = [p \in P |-> "new"] /\ file = [f \in F |-> "queued"]
        /\ occupied = 0 /\ live = 0 /\ stopped = FALSE /\ lateAdmission = FALSE
Active(p) == {f \in F : f[1] = p /\ file[f] = "active"}
Reserved == {f \in F : file[f] \in {"active","retained"}}
Claim(f) ==
    LET p == f[1] IN
    /\ file[f] = "queued" /\ ~stopped /\ occupied < MaxFiles
    /\ \A i \in 1..(f[2]-1) : file[<<p,i>>] # "queued"
    /\ Cardinality(Active(p)) < LocalLimit
    /\ project[p] = "ready" \/ (project[p] = "new" /\ live < MaxProjects)
    /\ project' = [project EXCEPT ![p] = IF @ = "new" THEN "setup" ELSE @]
    /\ file' = [file EXCEPT ![f] = "active"] /\ occupied' = occupied + 1
    /\ live' = (IF project[p] = "new" THEN live + 1 ELSE live)
    /\ lateAdmission' = (lateAdmission \/ stopped) /\ UNCHANGED stopped
Setup(p) == /\ project[p] = "setup" /\ project' = [project EXCEPT ![p] = "ready"]
            /\ UNCHANGED <<file, occupied, live, stopped, lateAdmission>>
Result(f, pending) ==
    /\ file[f] = "active" /\ project[f[1]] = "ready"
    /\ file' = [file EXCEPT ![f] = IF pending THEN "retained" ELSE "done"]
    /\ occupied' = (IF pending THEN occupied ELSE occupied - 1)
    /\ stopped' = (stopped \/ pending)
    /\ UNCHANGED <<project, live, lateAdmission>>
Drain(f) == /\ file[f] = "retained" /\ file' = [file EXCEPT ![f] = "done"]
            /\ occupied' = occupied - 1 /\ UNCHANGED <<project, live, stopped, lateAdmission>>
ReleaseProject(p) ==
    /\ project[p] = "ready" /\ Active(p) = {}
    /\ \A f \in F : f[1] = p => (file[f] = "done" \/ (stopped /\ file[f] = "queued"))
    /\ project' = [project EXCEPT ![p] = "done"] /\ live' = live - 1
    /\ UNCHANGED <<file, occupied, stopped, lateAdmission>>
Stop == /\ ~stopped /\ stopped' = TRUE /\ UNCHANGED <<project, file, occupied, live, lateAdmission>>
Next == Stop \/ (\E p \in P : Setup(p) \/ ReleaseProject(p))
        \/ (\E f \in F : Claim(f) \/ Drain(f) \/ Result(f, TRUE) \/ Result(f, FALSE))
Spec == Init /\ [][Next]_vars
FileBudget == occupied = Cardinality(Reserved) /\ occupied <= MaxFiles
ProjectBudget == live = Cardinality({p \in P : project[p] \in {"setup","ready"}}) /\ live <= MaxProjects
LocalBudget == \A p \in P : Cardinality(Active(p)) <= LocalLimit
NoClaimAfterCutoff == ~lateAdmission
============================================================================
