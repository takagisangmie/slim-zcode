package tools

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"zcode/internal/overlay"
	"zcode/internal/security"
)

type Object = map[string]any
type Tools struct {
	Root         string
	AllowPrivate bool
	Sessions     Sessions
	History      []string
}

func Str(o Object, key string) string                { s, _ := o[key].(string); return s }
func (t *Tools) Resolve(name string) (string, error) { return security.Safe(t.Root, name, false) }
func Hash(data []byte) string                        { return fmt.Sprintf("%x", sha256.Sum256(data)) }
func (t *Tools) Read(name string) ([]byte, error) {
	path, e := t.Resolve(name)
	if e != nil {
		return nil, e
	}
	st, e := os.Stat(path)
	if e != nil {
		return nil, e
	}
	if !st.Mode().IsRegular() || st.Size() > 16<<20 {
		return nil, errors.New("expected regular file up to 16 MiB")
	}
	return os.ReadFile(path)
}

type Change struct {
	Path, After string
	Before      []byte
	Exists      bool
	Mode        fs.FileMode
}

func atomic(path string, data []byte, mode fs.FileMode) error {
	dir := filepath.Dir(path)
	if e := os.MkdirAll(dir, 0755); e != nil {
		return e
	}
	f, e := os.CreateTemp(dir, ".slim-*")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	if _, e = f.Write(data); e == nil {
		e = f.Chmod(mode)
	}
	if e == nil {
		e = f.Sync()
	}
	ce := f.Close()
	if e != nil {
		return e
	}
	if ce != nil {
		return ce
	}
	return os.Rename(f.Name(), path)
}
func (t *Tools) Update(name string, edit bool, o Object) (Change, error) {
	ch := Change{Path: name, Mode: 0600}
	path, e := t.Resolve(name)
	if e != nil {
		return ch, e
	}
	b, e := t.Read(name)
	if e == nil {
		st, err := os.Stat(path)
		if err != nil {
			return ch, err
		}
		ch.Before = b
		ch.Exists = true
		ch.Mode = st.Mode().Perm()
	} else if edit || !os.IsNotExist(e) {
		return ch, e
	}
	old := string(b)
	normalize := func(s string) string {
		if strings.Contains(old, "\r\n") {
			return strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\n", "\r\n")
		}
		return s
	}
	next := normalize(Str(o, "content"))
	if edit {
		from, to := Str(o, "old_string"), Str(o, "new_string")
		if _, ok := o["new_string"].(string); !ok || from == "" {
			return ch, errors.New("old_string and new_string required")
		}
		if !strings.Contains(old, from) {
			from = normalize(from)
		}
		count := strings.Count(old, from)
		if count == 0 || count > 1 && o["replace_all"] != true {
			return ch, fmt.Errorf("literal matches: %d, need one or replace_all", count)
		}
		next = strings.ReplaceAll(old, from, normalize(to))
	} else if _, ok := o["content"].(string); !ok {
		return ch, errors.New("content required")
	}
	if len(next) > 16<<20 {
		return ch, errors.New("content exceeds 16 MiB")
	}
	ch.After = Hash([]byte(next))
	return ch, atomic(path, []byte(next), ch.Mode)
}
func (t *Tools) Undo(ch Change) error {
	p, e := t.Resolve(ch.Path)
	if e != nil {
		return e
	}
	b, e := os.ReadFile(p)
	if e != nil {
		return e
	}
	if Hash(b) != ch.After {
		return errors.New("file changed externally: " + ch.Path)
	}
	if !ch.Exists {
		return os.Remove(p)
	}
	return atomic(p, ch.Before, ch.Mode)
}
func glob(pattern, name string) bool {
	head, tail, more := strings.Cut(pattern, "/")
	part, rest, sub := strings.Cut(name, "/")
	if head == "**" {
		return !more || glob(tail, name) || sub && glob(pattern, rest)
	}
	ok, _ := filepath.Match(head, part)
	return ok && more == sub && (!sub || glob(tail, rest))
}
func (t *Tools) Search(ctx context.Context, dir, pattern string, grep bool) (string, error) {
	p, e := t.Resolve(dir)
	if e != nil {
		return "", e
	}
	var re *regexp.Regexp
	if grep {
		re, e = regexp.Compile(pattern)
		if e != nil {
			return "", e
		}
		if rg, _ := overlay.SearchBinary(); rg != "" {
			c := exec.CommandContext(ctx, rg, "--no-config", "--no-ignore", "--hidden", "--glob", "!.git", "--glob", "!.slim-zcode", "--max-count", "200", "--max-columns", "2048", "-n", "-H", "--", pattern, p)
			c.Dir = t.Root
			c.Env = security.CommandEnv()
			var b limited
			c.Stdout = &b
			if c.Run() == nil {
				return strings.ReplaceAll(b.String(), t.Root+string(filepath.Separator), ""), nil
			}
		}
	} else if !strings.Contains(pattern, "/") {
		pattern = "**/" + pattern
	}
	var out limited
	e = filepath.WalkDir(p, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if out.Len() >= 64000 {
			return fs.SkipAll
		}
		if d.IsDir() && (d.Name() == ".git" || strings.EqualFold(d.Name(), ".slim-zcode")) {
			return fs.SkipDir
		}
		if d.IsDir() || !d.Type().IsRegular() {
			return nil
		}
		rel, _ := filepath.Rel(t.Root, path)
		rel = filepath.ToSlash(rel)
		if !grep {
			local, _ := filepath.Rel(p, path)
			if glob(pattern, filepath.ToSlash(local)) {
				fmt.Fprintln(&out, rel)
			}
			return nil
		}
		data, err := t.Read(path)
		if err != nil || bytes.IndexByte(data, 0) >= 0 {
			return nil
		}
		scan := bufio.NewScanner(bytes.NewReader(data))
		scan.Buffer(nil, 16<<20)
		for n := 1; scan.Scan() && out.Len() < 64000; n++ {
			if re.Match(scan.Bytes()) {
				fmt.Fprintf(&out, "%s:%d:%s\n", rel, n, scan.Text())
			}
		}
		return scan.Err()
	})
	return out.String(), e
}

type limited struct{ bytes.Buffer }

func (l *limited) ReadFrom(r io.Reader) (int64, error) { return io.Copy(struct{ io.Writer }{l}, r) }

func (l *limited) Write(p []byte) (int, error) {
	l.Buffer.Write(p[:min(len(p), max(0, 64000-l.Len()))])
	return len(p), nil
}
func Run(ctx context.Context, root, line, input string, timeout time.Duration) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	t := Tools{Root: root}
	defer t.Sessions.Close()
	id, e := t.Sessions.Start(ctx, line, root)
	if e != nil {
		return "", e
	}
	if e = t.Sessions.FinishInput(id, input); e != nil && input != "" {
		return "", e
	}
	result, e := t.Poll(ctx, id, "", 300000, 16000)
	if e != nil {
		return "", e
	}
	if result["exit_code"] != 0 {
		return Str(result, "output"), fmt.Errorf("command failed (exit %v)", result["exit_code"])
	}
	return Str(result, "output"), nil
}

var _ io.Writer = (*limited)(nil)
