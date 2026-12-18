package tools

import (
	"context"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestJobTree(t *testing.T) {
	x := newTools(t)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	id, e := x.Sessions.Start(ctx, `$p=Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -WindowStyle Hidden -ArgumentList '-NoProfile -Command Start-Sleep -Seconds 45' -PassThru; [Console]::WriteLine($p.Id); Start-Sleep -Seconds 45`, x.Root)
	if e != nil {
		t.Fatal(e)
	}
	var pid int
	for pid == 0 {
		r, e := x.Poll(ctx, id, "", 200, 1000)
		if e != nil || r["exit_code"] != nil {
			t.Fatal(r, e)
		}
		if v := strings.TrimSpace(Str(r, "output")); v != "" {
			pid, e = strconv.Atoi(v)
			if e != nil {
				t.Fatal(v)
			}
		}
	}
	h, e := syscall.OpenProcess(syscall.SYNCHRONIZE, false, uint32(pid))
	if e != nil {
		t.Fatal(e)
	}
	defer syscall.CloseHandle(h)
	x.Sessions.Close()
	if status, e := syscall.WaitForSingleObject(h, 5000); e != nil || status != 0 {
		t.Fatal("child survived", status, e)
	}
}
