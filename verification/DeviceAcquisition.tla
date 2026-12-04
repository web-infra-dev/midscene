---------------------- MODULE DeviceAcquisition ----------------------
EXTENDS Naturals
CONSTANT Legacy
VARIABLES probe, cached, destroyed, usedEarly, successAfterClose
vars == <<probe, cached, destroyed, usedEarly, successAfterClose>>
Init == /\ probe = "idle" /\ cached = FALSE /\ destroyed = FALSE
        /\ usedEarly = FALSE /\ successAfterClose = FALSE
Connect == /\ ~destroyed /\ ~cached /\ probe \in {"idle","failed"}
           /\ probe' = "screen" /\ cached' = Legacy
           /\ UNCHANGED <<destroyed, usedEarly, successAfterClose>>
Join == /\ ~destroyed /\ cached /\ usedEarly' = (usedEarly \/ probe # "ready")
        /\ UNCHANGED <<probe, cached, destroyed, successAfterClose>>
ScreenInfo(ok) ==
    /\ probe = "screen"
    /\ probe' = (IF ok /\ (Legacy \/ ~destroyed) THEN "ready" ELSE "failed")
    /\ cached' = (IF Legacy THEN cached ELSE ok /\ ~destroyed)
    /\ successAfterClose' = (ok /\ destroyed /\ Legacy)
    /\ UNCHANGED <<destroyed, usedEarly>>
Destroy == /\ ~destroyed /\ destroyed' = TRUE /\ cached' = FALSE
           /\ UNCHANGED <<probe, successAfterClose, usedEarly>>
Next == Connect \/ Join \/ Destroy \/ (\E ok \in BOOLEAN : ScreenInfo(ok))
Spec == Init /\ [][Next]_vars
ReadyBeforeUse == ~usedEarly
CanRetry == (probe = "failed" /\ ~destroyed) => ~cached
DestroyWins == ~successAfterClose
=====================================================================
