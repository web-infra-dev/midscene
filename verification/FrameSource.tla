------------------------- MODULE FrameSource -------------------------
EXTENDS Naturals
\* iOS WDA MJPEG subscription. Frame bytes and wall time are abstracted.
VARIABLES stream, latest, waiting, readyAfterStop
vars == <<stream, latest, waiting, readyAfterStop>>
Init == /\ stream = "new" /\ latest = 0 /\ waiting = FALSE /\ readyAfterStop = FALSE
Ensure == /\ stream # "stopped" /\ ~waiting
          /\ stream' = (IF stream = "new" THEN "fetch" ELSE stream)
          /\ waiting' = (latest = 0) /\ UNCHANGED <<latest, readyAfterStop>>
Headers == /\ stream = "fetch" /\ stream' = "reading"
           /\ UNCHANGED <<latest, waiting, readyAfterStop>>
Chunk(id) == /\ stream = "reading" /\ latest' = id
             /\ UNCHANGED <<stream, waiting, readyAfterStop>>
EndOrError == /\ stream \in {"fetch","reading"} /\ stream' = "backoff"
              /\ UNCHANGED <<latest, waiting, readyAfterStop>>
Reconnect == /\ stream = "backoff" /\ stream' = "fetch"
             /\ UNCHANGED <<latest, waiting, readyAfterStop>>
Poll == /\ waiting /\ (latest # 0 \/ stream = "stopped")
        /\ waiting' = FALSE /\ readyAfterStop' = (stream = "stopped" /\ latest # 0)
        /\ UNCHANGED <<latest, stream>>
Deadline == /\ waiting /\ waiting' = FALSE /\ UNCHANGED <<stream, latest, readyAfterStop>>
Stop == /\ stream' = "stopped" /\ latest' = 0 /\ UNCHANGED <<waiting, readyAfterStop>>
Next == Ensure \/ Headers \/ (\E i \in {1,2} : Chunk(i)) \/ EndOrError \/ Reconnect \/ Poll \/ Deadline \/ Stop
Spec == Init /\ [][Next]_vars
ClearsFrame == stream = "stopped" => latest = 0
NoStaleReadiness == ~readyAfterStop
StopIsTerminal == [](stream = "stopped" => [](stream = "stopped"))
======================================================================
