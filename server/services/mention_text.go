package services

import (
	"regexp"
	"strings"
)

// mentionToken matches a mention as it is stored.
var mentionToken = regexp.MustCompile(`<@(&?)([a-z0-9]+)>`)

// mentionsToText puts names in place of the stored mention ids, for text read outside a chat. A lookup answers ""
// for someone it does not know, who is then named as the clients name them.
func mentionsToText(text string, userName, roleName func(id string) string) string {
	return mentionToken.ReplaceAllStringFunc(text, func(token string) string {
		match := mentionToken.FindStringSubmatch(token)
		lookup, unknown := userName, "unknown-user"
		if match[1] != "" {
			lookup, unknown = roleName, "unknown-role"
		}
		if name := lookup(match[2]); name != "" {
			return "@" + name
		}
		return "@" + unknown
	})
}

// remembered asks a lookup once for each id, for a text that can name the same person many times.
func remembered(lookup func(id string) string) func(id string) string {
	names := map[string]string{}
	return func(id string) string {
		name, known := names[id]
		if !known {
			name = lookup(id)
			names[id] = name
		}
		return name
	}
}

// gifLink matches a message that is nothing but a GIF: the address the picker sends, shown as a picture in the chat.
// Same rule as isGifLink in client/src/utils/messageText.ts.
var gifLink = regexp.MustCompile(`^https?://static\.klipy\.com/\S+$`)

// plainText is a message as a notification shows it: names for mentions, and "GIF" for a GIF's address.
func plainText(text string, userName, roleName func(id string) string) string {
	if gifLink.MatchString(strings.TrimSpace(text)) {
		return "GIF"
	}
	return mentionsToText(text, userName, roleName)
}
