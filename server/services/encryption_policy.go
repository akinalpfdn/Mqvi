package services

import (
	"fmt"

	"github.com/akinalp/mqvi/pkg"
)

// rejectEnablingEncryption is the one rule that keeps the current protocol off for DMs and servers.
// MLS lifts it here. Switching off stays allowed.
func rejectEnablingEncryption(enable bool) error {
	if !enable {
		return nil
	}
	return pkg.WithCode(
		fmt.Errorf("%w: end-to-end encryption cannot be switched on", pkg.ErrBadRequest),
		pkg.CodeEncryptionDisabled,
	)
}
