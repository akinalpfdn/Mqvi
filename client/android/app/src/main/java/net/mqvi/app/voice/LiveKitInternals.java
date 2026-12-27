package net.mqvi.app.voice;

import io.livekit.android.e2ee.E2EEManager;
import io.livekit.android.events.RoomEvent;
import io.livekit.android.room.Room;
import io.livekit.android.room.track.RemoteAudioTrack;
import io.livekit.android.room.track.RemoteVideoTrack;
import io.livekit.android.room.track.Track;
import livekit.org.webrtc.FrameCryptor;
import livekit.org.webrtc.RtpReceiver;

/**
 * LiveKit's per-track receiver and transformer methods are Kotlin-internal but public in
 * bytecode. Keep the calls here so signature changes fail at compile time.
 */
final class LiveKitInternals {
    private LiveKitInternals() {}

    static RtpReceiver receiverOf(Track track) {
        if (track instanceof RemoteVideoTrack) return ((RemoteVideoTrack) track).getReceiver$livekit_android_sdk_release();
        if (track instanceof RemoteAudioTrack) return ((RemoteAudioTrack) track).getReceiver$livekit_android_sdk_release();
        return null;
    }

    static boolean isDisposed(Track track) {
        return track.isDisposed$livekit_android_sdk_release();
    }

    static void replaceDecryptor(Room room, E2EEManager manager, RoomEvent.TrackSubscribed event, FrameCryptor cryptor) {
        manager.removeSubscribedTrack$livekit_android_sdk_release(
                event.getTrack(), event.getPublication(), event.getParticipant(), room);
        // Let Room install on the RTC thread and keep any metadata transformer ahead of decryption.
        room.installReceiveTransformers$livekit_android_sdk_release(event.getTrack(), cryptor);
    }
}
