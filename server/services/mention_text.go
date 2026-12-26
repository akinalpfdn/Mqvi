package services

import "regexp"

// mentionToken matches a mention as it is stored; a trailing "…" is one that a cut left without its end.
var mentionToken = regexp.MustCompile(`<@(&?)([a-z0-9]+)>|<@&?[a-z0-9]*…$`)

// mentionsToText puts names in place of the stored mention ids, for text read outside a chat. A lookup answers ""
// for someone it does not know, who is then named as the clients name them.
func mentionsToText(text string, userName, roleName func(id string) string) string {
	return mentionToken.ReplaceAllStringFunc(text, func(token string) string {
		match := mentionToken.FindStringSubmatch(token)
		lookup, unknown := userName, "unknown-user"
		if match[1] != "" {
			lookup, unknown = roleName, "unknown-role"
		}
		if match[2] == "" {
			return "…"
		}
		if name := lookup(match[2]); name != "" {
			return "@" + name
		}
		return "@" + unknown
	})
}
