/*
 * OpenTUI 0.2.15 writes native VT frames directly to the Windows standard
 * handle on its render thread. It starts a fresh positioned truecolour run
 * after each wide cell. Fold only redundant runs, without changing the
 * framebuffer, selection, or the original renderer's terminal state.
 */
#include <string.h>

typedef struct {
  unsigned row, col;
  const char *style, *bg, *text;
  bool bold;
} VtRun;

static unsigned vtNumber(const char **p, const char *end) {
  unsigned n = 0;
  while (*p < end && **p >= '0' && **p <= '9' && n < 10000)
    n = 10*n + (unsigned)(*(*p)++ - '0');
  return n;
}

static bool vtColor(const char **p, const char *end, const char *prefix) {
  if (end - *p < 13 || memcmp(*p, prefix, 7)) return false;
  *p += 7;
  for (int i = 0; i < 3; ++i) {
    const char *before = *p;
    if (vtNumber(p, end) > 255 || *p == before || *p >= end ||
        *(*p)++ != (i == 2 ? 'm' : ';')) return false;
  }
  return true;
}

static bool vtRun(const char *p, const char *end, VtRun *r) {
  if (end-p < 33 || *p++ != '\033' || *p++ != '[') return false;
  r->row = vtNumber(&p, end);
  if (!r->row || p == end || *p++ != ';') return false;
  r->col = vtNumber(&p, end);
  if (!r->col || p == end || *p++ != 'H') return false;
  r->style = p;
  if (!vtColor(&p, end, "\033[38;2;")) return false;
  r->bg = p;
  if (!vtColor(&p, end, "\033[48;2;")) return false;
  r->bold = end-p >= 4 && !memcmp(p, "\033[1m", 4);
  if (r->bold) p += 4;
  r->text = p;
  return p < end && (unsigned char)*p >= 32;
}

// Keep absolute positioning for ambiguous-width glyphs and non-adjacent
// cells. Never infer widths for emoji, combining marks or escape sequences.
static int vtWidth(const char *p, const char *end) {
  int w = 0;
  while (p < end) {
    unsigned a = (unsigned char)*p++;
    if (a >= 32 && a < 127) { w++; continue; }
    if (a < 0xe0 || a > 0xef || end-p < 2 || (p[0]&192)!=128 || (p[1]&192)!=128)
      return -1;
    unsigned u = ((a&15)<<12) | ((p[0]&63)<<6) | (p[1]&63);
    if (!((u>=0x4e00 && u<=0x9fff) || (u>=0x3000 && u<=0x3002) ||
          (u>=0xff01 && u<=0xff60))) return -1;
    w += 2;
    p += 2;
  }
  return w;
}

static size_t compactVt(const char *p, size_t length, char *out) {
  const char *end = p + length;
  char *dst = out;
  while (p < end) {
    VtRun run;
    // Starting at an explicit reset ensures no bold/italic state survives.
    if (end-p < 4 || memcmp(p, "\033[0m", 4) || !vtRun(p+4,end,&run)) {
      *dst++ = *p++;
      continue;
    }
    memcpy(dst,p,run.text-p);
    dst += run.text-p;
    p = run.text;
    for (;;) {
      while (p < end && (unsigned char)*p >= 32) *dst++ = *p++;
      VtRun next;
      if (end-p < 4 || memcmp(p,"\033[0m",4) || !vtRun(p+4,end,&next)) break;
      int width = vtWidth(run.text,p);
      if (width < 0 || next.row != run.row || next.col != run.col + width) {
        memcpy(dst,p+4,next.style-(p+4));
        dst += next.style-(p+4);
      }
      if (run.bg-run.style != next.bg-next.style ||
          memcmp(run.style,next.style,next.bg-next.style)) {
        memcpy(dst,next.style,next.bg-next.style);
        dst += next.bg-next.style;
      }
      size_t bg = (size_t)(next.text-next.bg) - (next.bold ? 4 : 0);
      if ((size_t)(run.text-run.bg) - (run.bold ? 4 : 0) != bg ||
          memcmp(run.bg,next.bg,bg)) {
        memcpy(dst,next.bg,bg);
        dst += bg;
      }
      if (run.bold != next.bold) {
        memcpy(dst,next.bold ? "\033[1m" : "\033[22m",next.bold ? 4 : 5);
        dst += next.bold ? 4 : 5;
      }
      p = next.text;
      run = next;
    }
  }
  return (size_t)(dst-out);
}

#include "windows-vt-grid.h"

typedef void (*VtWriter)(void *, const char *, size_t);
typedef bool (*VtViewport)(VtGrid *);
typedef struct {
  VtGrid grid;
  VtWriter write;
  VtViewport viewport;
  void *ctx;
  size_t pending;
  bool sync;
  char input[VT_CAP], direct[VT_CAP], trial[VT_CAP];
  char mode[8];
} VtStream;

static void vtMode(VtStream *s, const char *data, size_t n) {
  // Track transitions even when console mode changes straddle pipe reads.
  for (size_t i=0;i<n;i++) {
    memmove(s->mode,s->mode+1,7);
    s->mode[7]=data[i];
    if (!memcmp(s->mode,"\033[?1049h",8)) s->grid.alt=true;
    if (!memcmp(s->mode,"\033[?1049l",8)) s->grid.alt=false;
  }
}

static void vtPass(VtStream *s, const char *data, size_t n) {
  if (!n) return;
  vtInvalidate(&s->grid);
  vtMode(s,data,n);
  s->write(s->ctx,data,n);
}

static void vtFlush(VtStream *s) {
  vtPass(s,s->input,s->pending);
  s->pending=0;
  s->sync=false;
}

// Hold only a possible marker prefix outside a synchronized frame. Inside,
// issue one write per complete frame, regardless of the pipe read boundaries.
static void vtFeed(VtStream *s, const char *p, size_t n) {
  while (n) {
    if (!s->sync) {
      if (!s->pending && *p!='\033') {
        const char *next=(const char *)memchr(p,'\033',n);
        size_t pass=next ? (size_t)(next-p) : n;
        vtPass(s,p,pass);
        p+=pass; n-=pass;
        continue;
      }
      if (*p!=VT_BEGIN[s->pending]) { vtFlush(s); continue; }
      s->input[s->pending++]=*p++; --n;
      s->sync=s->pending==VT_MARK;
      continue;
    }
    if (s->pending==VT_CAP) {
      // Never end a console write halfway through a multibyte scalar.
      size_t keep=0;
      if (((unsigned char)*p&192)==128) {
        keep=1;
        while (keep<4 && ((unsigned char)s->input[VT_CAP-keep]&192)==128) ++keep;
      }
      vtPass(s,s->input,VT_CAP-keep);
      if (keep) {
        size_t extra=0;
        while (extra<n && extra<4-keep && ((unsigned char)p[extra]&192)==128) ++extra;
        memcpy(s->input,s->input+VT_CAP-keep,keep);
        memcpy(s->input+keep,p,extra);
        vtPass(s,s->input,keep+extra);
        p+=extra; n-=extra;
      }
      s->pending=0; s->sync=false;
      continue;
    }
    s->input[s->pending++]=*p++; --n;
    if (s->input[s->pending-1]!='l' && s->input[s->pending-1]!='h') continue;
    const char *mark=s->input+s->pending-VT_MARK;
    if (!memcmp(mark,VT_BEGIN,VT_MARK)) {
      vtPass(s,s->input,s->pending-VT_MARK);
      s->pending=VT_MARK;
      continue;
    }
    if (memcmp(mark,VT_END,VT_MARK)) continue;
    if (!s->viewport(&s->grid)) vtFlush(s);
    else {
      size_t count=vtFrame(&s->grid,s->input,s->pending,s->direct,s->trial);
      if (!s->grid.valid) vtMode(s,s->input,s->pending);
      s->write(s->ctx,s->direct,count);
      s->pending=0;
      s->sync=false;
    }
  }
}

#ifndef VT_COMPACT_TEST
#define VT_SIZE (256*1024)
static HANDLE vtConsole, vtWriter, vtThread;
static char vtBuffers[VT_SIZE];
static VtStream vtStream;

static bool vtViewport(VtGrid *g) {
  CONSOLE_SCREEN_BUFFER_INFO info;
  if (!GetConsoleScreenBufferInfo(vtConsole,&info)) return false;
  return vtSize(g,info.srWindow.Bottom-info.srWindow.Top+1,
                info.srWindow.Right-info.srWindow.Left+1);
}

static void vtWrite(void *context, const char *bytes, size_t count) {
  DWORD n;
  while (count && WriteFile((HANDLE)context,bytes,(DWORD)count,&n,NULL) && n) {
    count-=n;
    bytes+=n;
  }
  if (count) vtInvalidate(&vtStream.grid);
}

static DWORD WINAPI vtPump(void *arg) {
  HANDLE reader = (HANDLE)arg;
  char *bytes = vtBuffers;
  DWORD count, carry = 0;
  wchar_t screen[8];
  memset(&vtStream,0,sizeof(vtStream));
  vtStream.write=vtWrite;
  vtStream.ctx=vtConsole;
  vtStream.viewport=vtViewport;
  // createCliRenderer may have selected the alternate screen before the
  // output pipe is installed. Later mode changes are observed on the wire.
  DWORD size=GetEnvironmentVariableW(L"OTUI_USE_ALTERNATE_SCREEN",screen,8);
  vtStream.grid.alt=size==4 && !lstrcmpiW(screen,L"true");
  while (ReadFile(reader,bytes+carry,VT_SIZE-carry,&count,NULL) && count) {
    count += carry;
    // A byte-mode pipe can split a UTF-8 scalar between two reads.
    DWORD start = count-1;
    while (start && count-start<4 && (bytes[start]&192)==128) --start;
    unsigned lead = (unsigned char)bytes[start];
    unsigned size = lead>=240 ? 4 : lead>=224 ? 3 : lead>=192 ? 2 : 1;
    carry = count-start < size ? count-start : 0;
    count -= carry;
    vtFeed(&vtStream,bytes,count);
    memmove(bytes,bytes+count,carry);
  }
  vtFlush(&vtStream);
  if (carry) vtWrite(vtConsole,bytes,carry);
  vtSize(&vtStream.grid,0,0);
  CloseHandle(reader);
  return 0;
}

static napi_value startConsoleOutput(napi_env env, napi_callback_info info) {
  DWORD mode;
  HANDLE reader;
  napi_value result;
  if (!vtThread) {
    vtConsole = GetStdHandle(STD_OUTPUT_HANDLE);
    if (GetConsoleMode(vtConsole,&mode) && (mode & 4) && GetConsoleOutputCP() == CP_UTF8 &&
        CreatePipe(&reader,&vtWriter,NULL,VT_SIZE)) {
      vtThread = CreateThread(NULL,0,vtPump,reader,0,NULL);
      if (!vtThread || !SetStdHandle(STD_OUTPUT_HANDLE,vtWriter)) {
        CloseHandle(vtWriter);
        if (vtThread) {
          WaitForSingleObject(vtThread,INFINITE);
          CloseHandle(vtThread);
          vtThread = NULL;
        } else CloseHandle(reader);
      }
    }
  }
  create_int64_result(env,vtThread != NULL,&result);
  return result;
}

static napi_value stopConsoleOutput(napi_env env, napi_callback_info info) {
  napi_value result;
  if (vtThread) {
    SetStdHandle(STD_OUTPUT_HANDLE,vtConsole);
    CloseHandle(vtWriter);
    // A suspended console must not block process shutdown indefinitely.
    if (WaitForSingleObject(vtThread,2000) == WAIT_OBJECT_0) {
      CloseHandle(vtThread);
      vtThread = NULL;
    }
  }
  create_int64_result(env,0,&result);
  return result;
}
#endif
