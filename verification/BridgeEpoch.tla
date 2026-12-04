-------------------------- MODULE BridgeEpoch --------------------------
EXTENDS Naturals
CONSTANT Legacy
VARIABLES issued, socket, handshake, inflight, delivered, oldTimerClosedNew
vars == <<issued, socket, handshake, inflight, delivered, oldTimerClosedNew>>
Init == /\ issued = 0 /\ socket = 0 /\ handshake = {}
        /\ inflight = {} /\ delivered = {} /\ oldTimerClosedNew = FALSE
Connect == /\ issued < 2 /\ socket = 0 /\ issued' = issued + 1
           /\ socket' = issued' /\ handshake' = handshake \cup {socket'}
           /\ UNCHANGED <<inflight, delivered, oldTimerClosedNew>>
Accept == /\ socket \in handshake /\ handshake' = handshake \ {socket}
          /\ UNCHANGED <<issued, socket, inflight, delivered, oldTimerClosedNew>>
Disconnect == /\ socket # 0 /\ socket' = 0
              /\ handshake' = (IF Legacy THEN handshake ELSE handshake \ {socket})
              /\ UNCHANGED <<issued, inflight, delivered, oldTimerClosedNew>>
Timeout(id) == /\ id \in handshake /\ handshake' = handshake \ {id}
               /\ socket' = (IF Legacy \/ socket = id THEN 0 ELSE socket)
               /\ oldTimerClosedNew' = (oldTimerClosedNew \/ (socket # 0 /\ socket # id /\ socket' = 0))
               /\ UNCHANGED <<issued, inflight, delivered>>
Call == /\ socket # 0 /\ socket \notin handshake /\ inflight' = inflight \cup {socket}
        /\ UNCHANGED <<issued, socket, handshake, delivered, oldTimerClosedNew>>
Reply(id) == /\ id \in inflight /\ inflight' = inflight \ {id}
             /\ delivered' = (IF socket # 0 /\ (Legacy \/ socket = id)
                               THEN delivered \cup {<<id, socket>>} ELSE delivered)
             /\ UNCHANGED <<issued, socket, handshake, oldTimerClosedNew>>
Next == Connect \/ Accept \/ Disconnect \/ Call \/ (\E id \in 1..2 : Timeout(id) \/ Reply(id))
Spec == Init /\ [][Next]_vars
TimerOwner == ~oldTimerClosedNew
ReplyOwner == \A pair \in delivered : pair[1] = pair[2]
=======================================================================
