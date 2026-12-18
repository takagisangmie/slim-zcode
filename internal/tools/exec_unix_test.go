//go:build !windows

package tools

import (
	"context"

	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// The descendant holds stdout open. Draining it before sleep finishes
// requires terminating the child as well as the shell.
func TestProcessGroup(t *testing.T) {
	for _, how := range []string{"cancel", "close", "shell-exit"} {
		t.Run(how, func(t *testing.T) {
			x := newTools(t)
			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
			defer cancel()
			id, err := x.Sessions.Start(ctx, `sleep 30 & printf '%s %s\n' "$$" "$!"; read -r line; exit 0`, x.Root)
			if err != nil {
				t.Fatal(err)
			}
			var output string
			for !strings.Contains(output, "\n") {
				r, e := x.Poll(ctx, id, "", 50, 256)
				if e != nil || r["session_id"] == nil {
					t.Fatal(r, e)
				}
				output += Str(r, "output")
			}
			ids := strings.Fields(output)
			if len(ids) != 2 {
				t.Fatal(output)
			}
			leader, _ := strconv.Atoi(ids[0])
			child, _ := strconv.Atoi(ids[1])
			if leader <= 1 || child <= 1 {
				t.Fatal(output)
			}
			group, e := syscall.Getpgid(child)
			if e != nil || group != leader || group == syscall.Getpgrp() {
				t.Fatalf("child group=%d shell=%d err=%v", group, leader, e)
			}
			done := make(chan struct{})
			go func() {
				defer close(done)
				switch how {
				case "cancel":
					cancel()
				case "shell-exit":
					if err := x.Sessions.FinishInput(id, "done\n"); err != nil {
						t.Error(err)
					}
				case "close":
					x.Sessions.Close()
					return
				}
				r, e := x.Poll(t.Context(), id, "", 5000, 256)
				if e != nil || r["exit_code"] == nil {
					t.Error(r, e)
				}
			}()
			select {
			case <-done:
			case <-time.After(7 * time.Second):
				if pgid, e := syscall.Getpgid(child); e == nil && pgid == leader {
					_ = syscall.Kill(child, syscall.SIGKILL)
				}
				t.Fatal("child held session open")
			}
		})
	}
}
