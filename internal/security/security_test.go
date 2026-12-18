package security

import (
	"strings"
	"testing"
)

func TestCommandEnvAndRedaction(t *testing.T) {
	for _, key := range []string{"ZCODE_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CI_TOKEN", "AWS_SECRET_ACCESS_KEY", "PASSWORD", "BASH_ENV", "OTHER_AUTH"} {
		t.Setenv(key, "mock-123-sensitive")
	}
	t.Setenv("PUBLIC_TEST_VAR", "visible")
	got := strings.Join(CommandEnv(), "\n")
	if strings.Contains(got, "mock-123-sensitive") || !strings.Contains(got, "PUBLIC_TEST_VAR=visible") {
		t.Fatal("incorrect environment filter")
	}
	Register("mock-123-sensitive")
	out, tail := RedactChunk("prefix mock-123")
	end, rem := RedactChunk(tail + "-sensitive suffix")
	if out+end+rem != "prefix [REDACTED] suffix" {
		t.Fatal("leaked split secret")
	}
}
