package net.mqvi.app.voice;

import io.livekit.android.room.track.RemoteAudioTrack;
import io.livekit.android.room.track.RemoteVideoTrack;
import io.livekit.android.room.track.Track;
import livekit.org.webrtc.RtpReceiver;

/**
 * LiveKit Android keeps a remote track's RtpReceiver `internal`; Kotlin outside the SDK cannot name
 * it, Java can (the getter is public in bytecode). Needed to put our own frame cryptor on an
 * encrypted share (VoiceEngine.decryptOnly). A rename in a future SDK breaks this build, not the app.
 */
final class LiveKitInternals {
    private LiveKitInternals() {}

    static RtpReceiver receiverOf(Track track) {
        if (track instanceof RemoteVideoTrack) return ((RemoteVideoTrack) track).getReceiver$livekit_android_sdk_release();
        if (track instanceof RemoteAudioTrack) return ((RemoteAudioTrack) track).getReceiver$livekit_android_sdk_release();
        return null;
    }
}
