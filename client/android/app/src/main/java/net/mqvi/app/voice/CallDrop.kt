package net.mqvi.app.voice

/** What becomes of a DM or group call whose room is gone. */
internal enum class CallDrop {
    /** Ask the server for a new token: it knows whether the call is still here. */
    REJOIN,
    /** Another device of the user has the call. */
    MOVED,
    END,
    /** The page is awake and rejoins by itself. */
    PAGE;

    companion object {
        fun of(reason: String, owner: VoiceHost.Owner, pageAwake: Boolean): CallDrop {
            if (owner.groupId != null && owner.rejoinKey != null) return REJOIN
            if (reason == "ROOM_DELETED" || reason == "PARTICIPANT_REMOVED") return END
            if (pageAwake) return PAGE
            if (reason != "DUPLICATE_IDENTITY") return END
            // Pushed out by the same user. Only a call that was moved here has a key to come back with:
            // the device it left may have returned with its old token.
            return if (owner.rejoinKey != null) REJOIN else MOVED
        }
    }
}
