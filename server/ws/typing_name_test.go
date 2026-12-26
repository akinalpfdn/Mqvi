package ws

import "testing"

// Whoever watches someone type sees the name the chat shows, not the account name.
func TestTyping_CarriesTheDisplayName(t *testing.T) {
	want := TypingUser{UserID: "u1", Username: "deniz99", DisplayName: "Deniz"}
	h := NewHub()
	h.SetUserInfo(want.UserID, want.Username, want.DisplayName, "")
	got := map[string]TypingUser{}
	h.OnChannelTyping(func(user TypingUser, channelID string) { got[channelID] = user })
	h.OnVoiceTyping(func(user TypingUser, channelID string) { got[channelID] = user })
	h.OnDMTyping(func(user TypingUser, channelID string) { got[channelID] = user })
	c := &Client{hub: h, userID: want.UserID}

	c.handleTyping(Event{Op: OpTyping, Data: TypingData{ChannelID: "text"}})
	c.handleTyping(Event{Op: OpVoiceTyping, Data: TypingData{ChannelID: "voice"}})
	c.handleDMTyping(Event{Op: OpDMTypingStart, Data: map[string]string{"dm_channel_id": "dm"}})

	for _, conversation := range []string{"text", "voice", "dm"} {
		if got[conversation] != want {
			t.Errorf("%s: got %+v, want %+v", conversation, got[conversation], want)
		}
	}
}
