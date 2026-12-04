-------------------------- MODULE RdpDispatch --------------------------
\* Command admission in native/rdp/src/main.cpp. Sample connectivity at dispatch.
VARIABLES connected, command, wasConnected, invoked, result
vars == <<connected, command, wasConnected, invoked, result>>
Device == {"size", "screenshot", "mouseMove", "mouseButton", "wheel", "keyPress", "typeText", "clearInput"}
Init == /\ connected = FALSE /\ command = "none" /\ wasConnected = FALSE
        /\ invoked = FALSE /\ result = "none"
Dispatch(c, valid, ioOk) ==
    /\ command' = c /\ wasConnected' = connected
    /\ invoked' = (CASE c = "connect" -> ~connected /\ valid
                      [] c = "disconnect" -> TRUE
                      [] OTHER -> c \in Device /\ connected /\ valid)
    /\ connected' = (CASE c = "connect" -> connected \/ (valid /\ ioOk)
                        [] c = "disconnect" -> FALSE
                        [] OTHER -> connected)
    /\ result' = (CASE c = "unknown" -> "unsupported"
                     [] c = "connect" /\ connected -> "alreadyConnected"
                     [] c \in Device /\ ~connected -> "unavailable"
                     [] c = "disconnect" -> "ok"
                     [] OTHER -> IF valid /\ ioOk THEN "ok" ELSE "error")
Drop == /\ connected /\ connected' = FALSE /\ UNCHANGED <<command, wasConnected, invoked, result>>
Next == Drop \/ (\E c \in Device \cup {"connect","disconnect","unknown"}, ok \in BOOLEAN :
                   Dispatch(c, TRUE, ok) \/ (c \in {"connect","mouseMove","mouseButton","wheel","keyPress","typeText"}
                                            /\ Dispatch(c, FALSE, ok)))
Spec == Init /\ [][Next]_vars
RequiresConnection == (invoked /\ command \in Device) => wasConnected
RejectUnknown == command = "unknown" => (~invoked /\ result = "unsupported")
DuplicateConnect == (wasConnected /\ command = "connect") => (~invoked /\ result = "alreadyConnected")
========================================================================
