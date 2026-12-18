package tools

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func newTools(t *testing.T) *Tools {
	x := &Tools{Root: t.TempDir()}
	t.Cleanup(x.Sessions.Close)
	return x
}
func TestFileOperations(t *testing.T) {
	x := newTools(t)
	t.Setenv("ZCODE_DISABLE_EMBEDDED_RG", "1")
	if _, e := x.Resolve("../escape"); e == nil {
		t.Fatal("outside")
	}
	p := filepath.Join(x.Root, "中文 路径.txt")
	if e := os.WriteFile(p, []byte("first\r\nsecond\r\n"), 0600); e != nil {
		t.Fatal(e)
	}
	edit, e := x.Update(p, true, Object{"old_string": "first\nsecond", "new_string": "new\nline"})
	if e != nil {
		t.Fatal(e)
	}
	if b, e := x.Read(p); string(b) != "new\r\nline\r\n" || e != nil {
		t.Fatal(string(b), e)
	}
	if out, e := x.Search(t.Context(), ".", "new", true); e != nil || !strings.Contains(out, "中文 路径.txt:1:new") {
		t.Fatal(out, e)
	}
	if out, e := x.Search(t.Context(), ".", "**/*.txt", false); e != nil || !strings.Contains(out, "中文 路径.txt") {
		t.Fatal(out, e)
	}
	if e = x.Undo(edit); e != nil {
		t.Fatal(e)
	}
	if _, e = x.Update(p, false, Object{"content": "three\nfour"}); e != nil {
		t.Fatal(e)
	}
	if b, e := x.Read(p); string(b) != "three\r\nfour" || e != nil {
		t.Fatal(string(b), e)
	}
	if e = x.Undo(edit); e == nil {
		t.Fatal("undid conflicting edit")
	}
}
