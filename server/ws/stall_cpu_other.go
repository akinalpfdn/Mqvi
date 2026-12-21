//go:build !linux && !darwin

package ws

import "time"

func processCPU() (time.Duration, bool) { return 0, false }
