/* Build as a standalone test with either cl /std:c11 or gcc -std=c11. */
#include <assert.h>
#include <stdbool.h>
#include <stdio.h>
#define VT_COMPACT_TEST
#include "../scripts/windows-vt-output.h"

#define RESET "\033[0m"
#define FG "\033[38;2;229;231;235m"
#define BG "\033[48;2;15;20;25m"
#define BOLD "\033[1m"
#define HAN "\xe5\x85\xa8"
#define ARROW "\xe2\x86\x92"
#define RUN(col) RESET "\033[3;" #col "H" FG BG

static void check(const char *source, const char *expected) {
  char out[4096];
  size_t n = strlen(source);
  size_t result = compactVt(source,n,out);
  assert(result == strlen(expected));
  assert(memcmp(out,expected,result) == 0);
  // Arbitrarily fragmented writes must remain in bounds.
  for (size_t i=0; i<=n; ++i) {
    assert(compactVt(source,i,out) <= i);
    assert(compactVt(source+i,n-i,out) <= n-i);
  }
}


/* Minimal reference terminal. It consumes both streams independently, with
 * explicit SU/SD row copies, cursor state and a cell-by-cell comparison. */
#define ROWS 48
#define COLS 160
typedef struct {
  VtCell cells[ROWS][COLS];
  VtCursor cursor;
  int top, bottom, shifts, lastDelta, first;
} Screen;
static Screen original, result;
static int rows, cols;
static VtStream stream;
static char collected[VT_CAP*2+1];
static size_t received;
static int writes;

static void collect(void *ctx, const char *p, size_t n) {
  (void)ctx;
  assert(received+n<sizeof(collected));
  memcpy(collected+received,p,n);
  received+=n;
  collected[received]=0;
  writes++;
}
static bool viewport(VtGrid *g) { return vtSize(g,rows,cols); }

static void resetScreens(int h, int w) {
  rows=h; cols=w;
  memset(&original,0,sizeof(original));
  original.bottom=h-1;
  for (int r=0;r<h;r++) for (int x=0;x<w;x++) original.cells[r][x]=vtBlank;
  result=original;
}

static void push(const char *p, size_t n, size_t chunk) {
  received=0; writes=0;
  while (n) {
    size_t part=n<chunk ? n : chunk;
    vtFeed(&stream,p,part);
    n-=part; p+=part;
  }
}

static void scroll(Screen *s, int delta) {
  assert(!memcmp(&s->cursor.style,&vtDefault,sizeof(VtStyle)));
  int k=abs(delta);
  assert(k>0 && k<=20 && s->top+k<=s->bottom);
  s->first=s->top;
  s->lastDelta=delta;
  s->shifts++;
  if (delta<0 && !stream.grid.alt) assert(s->top>=1);
  for (int i=0;i<=s->bottom-s->top;i++) {
    int r=delta>0 ? s->bottom-i : s->top+i;
    if (r-delta<s->top || r-delta>s->bottom) {
      for (int x=0;x<cols;x++) s->cells[r][x]=vtBlank;
    } else memcpy(s->cells[r],s->cells[r-delta],sizeof(s->cells[r]));
  }
}

static void emulate(Screen *s, const char *p, size_t len) {
  assert(len>=16 && !memcmp(p,VT_BEGIN,8) && !memcmp(p+len-8,VT_END,8));
  const char *end=p+len-8;
  p+=8;
  VtCursor *c=&s->cursor;
  while (p<end) {
    if (*p!='\033') {
      VtCell item={0};
      assert(vtChar(&item,&p,end));
      assert(c->x>=0 && c->x+item.width<=cols && c->y>=0 && c->y<rows);
      item.style=c->style;
      VtCell *line=s->cells[c->y];
      VtCell space=vtBlank;
      space.style=c->style;
      if (!line[c->x].width && c->x) line[c->x-1]=space;
      if (line[c->x+item.width-1].width==2 && c->x+item.width<cols)
        line[c->x+item.width]=space;
      line[c->x++]=item;
      if (item.width==2) {
        VtCell continuation={0};
        continuation.style=c->style;
        line[c->x++]=continuation;
      }
      continue;
    }
    ++p;
    if (*p==']') { while (p<end && *p++!='\007') {} continue; }
    assert(*p=='['); ++p;
    if (*p=='?') {
      assert(!memcmp(p,"?25",3));
      c->visible=p[3]=='h'; p+=4;
      continue;
    }
    int a[32]={0}, count=1;
    for (;p<end;p++) {
      if (*p>='0' && *p<='9') a[count-1]=10*a[count-1]+*p-'0';
      else if (*p==';') { count++; assert(count<=32); }
      else break;
    }
    assert(p<end);
    switch (*p++) {
      case 'H': c->y=a[0]?a[0]-1:0; c->x=a[1]?a[1]-1:0; break;
      case 'm': assert(vtSgr(&c->style,a,count)); break;
      case ' ': assert(*p=='q'); p++; break;
      case 'r':
        s->top=a[0]?a[0]-1:0; s->bottom=a[1]?a[1]-1:rows-1;
        assert(s->top>=0 && s->bottom<rows);
        c->x=c->y=0;
        break;
      case 'S': scroll(s,-a[0]); break;
      case 'T': scroll(s,a[0]); break;
      case 'J':
      case 'K': {
        VtCell blank=vtBlank;
        blank.style=c->style;
        bool full=p[-1]=='J';
        for (int r=full?0:c->y;r<(full?rows:c->y+1);r++)
          for (int x=a[0]==2?0:c->x;x<cols;x++) s->cells[r][x]=blank;
        break;
      }
      default: assert(0);
    }
  }
}

static void compareFrame(const char *src, size_t size, size_t chunk) {
  push(src,size,chunk);
  assert(writes==1 && !stream.pending);
  emulate(&original,src,size);
  emulate(&result,collected,received);
  assert(result.top==0 && result.bottom==rows-1);
  assert(original.cursor.x==result.cursor.x && original.cursor.y==result.cursor.y);
  assert(original.cursor.visible==result.cursor.visible);
  assert(!memcmp(&original.cursor.style,&result.cursor.style,sizeof(VtStyle)));
  for (int y=0;y<rows;y++) for (int x=0;x<cols;x++) {
    if (!vtEqual(&original.cells[y][x],&result.cells[y][x])) {
      fprintf(stderr,"cell mismatch row %d col %d\n",y,x);
      abort();
    }
  }
}

static char frame[VT_CAP+1];
static void fixture(int offset, int overlay, size_t chunk) {
  char *p=frame;
  p+=sprintf(p,VT_BEGIN "\033[?25l" RESET);
  for (int y=0;y<rows;y++) {
    int row=y+offset;
    p+=sprintf(p,"\033[%d;1H" RESET FG BG,y+1);
    for (int x=0;x<32;x++) {
      if (overlay && y==11 && x==8) p+=sprintf(p,"\033[7;4;38;5;33;48;5;247m");
      if (overlay && y==11 && x==12) p+=sprintf(p,RESET FG BG);
      *p++=(char)0xe5; *p++=(char)0x85; *p++=(char)(0x80+((row*11+x)%64));
    }
    p+=sprintf(p,"\xe2\x94\x82\033[93;40m%02d\033[39;49m%c",row%100,y==offset%rows?'#':' ');
    // A stationary right pane with nonuniform rows and a moving overlay.
    p+=sprintf(p,"\033[38;5;120;48;5;238m%s%02d" RESET,
               overlay && y==13 ? "MENU" : "SIDE",y);
    for (int x=74;x<cols;x++) *p++=' ';
  }
  p+=sprintf(p,"\033[12;9H%s" VT_END,overlay?"\033[?25h":"\033[?25l");
  compareFrame(frame,(size_t)(p-frame),chunk);
}

static void testScroll(void) {
  for (int alt=0;alt<2;alt++) {
    const char *mode=alt?"\033[?1049h":"\033[?1049l";
    push(mode,8,1);
    assert(received==8 && !memcmp(mode,collected,8) && stream.grid.alt==!!alt);
    for (int k=3;k<=12;k*=2) {
      resetScreens(32,86);
      vtInvalidate(&stream.grid);
      fixture(20,0,7);
      assert(stream.grid.valid);
      fixture(20-k,1,1);
      assert(result.lastDelta==k && result.shifts==1);
      fixture(20,0,53);
      assert(result.lastDelta==-k && result.shifts==2);
      assert(result.first==(alt?0:1));
    }
  }
  resetScreens(30,80);
  fixture(25,0,133);
  assert(stream.grid.valid && !result.shifts);
  fixture(22,1,4096);
  assert(result.lastDelta==3);
  const char *styles=VT_BEGIN "\033[?25l\033[1;1H\033[1;2;3;4;5;6;7;8;9;32;101mABC"
    "\033[22;23;24;25;26;27;28;29;39;49m" ARROW "e\xcc\x81" HAN RESET "\033[8;3H" VT_END;
  compareFrame(styles,strlen(styles),3);
  assert(result.cells[0][0].style.attrs==1022 && result.cells[0][3].style.attrs==0);
  const char *clear=VT_BEGIN "\033[2J\033[2;3H\033[2K\033[K\033[0K" VT_END;
  compareFrame(clear,strlen(clear),2);
}

static void testFallback(void) {
  const char *cases[]={
    "\033]52;c;YWJj\007\033[?1006h\033[?1006l",
    VT_BEGIN "\033]8;;https://example.org\007link\033]8;;\007" VT_END,
    VT_BEGIN "\033]52;c;YWJj\007" VT_END,
    VT_BEGIN "\033[12345m" VT_END, VT_BEGIN "\033_Gx\033\\" VT_END,
    VT_BEGIN "\033Pqtest\033\\" VT_END, VT_BEGIN "\033[3J" VT_END,
    VT_BEGIN "\033[1;1He\xcc\x81\xcc\x81\xcc\x81\xcc\x81\xcc\x81\xcc\x81\xcc\x81\xcc\x81" VT_END,
    VT_BEGIN "\033[1;1H\xff" VT_END,
  };
  for (size_t i=0;i<sizeof(cases)/sizeof(*cases);i++) {
    const char *src=cases[i];
    size_t n=strlen(src);
    for (size_t chunk=1;chunk<=n;chunk++) {
      stream.grid.valid=true;
      push(src,n,chunk);
      vtFlush(&stream);
      assert(!stream.grid.valid && received==n && !memcmp(src,collected,n));
    }
  }
  memset(frame,'X',VT_CAP+1); memcpy(frame,VT_BEGIN,8);
  push(frame,VT_CAP+1,317);
  assert(received==VT_CAP+1 && !memcmp(frame,collected,received));
  push(VT_BEGIN "partial",15,2);
  vtFlush(&stream);
  assert(received==15 && !memcmp(collected,VT_BEGIN "partial",15));
  assert(!vtSize(&stream.grid,257,80) && !vtSize(&stream.grid,24,513));
}

static void replay(const char *path) {
  FILE *f=fopen(path,"rb");
  assert(f);
  fseek(f,0,SEEK_END);
  long size=ftell(f);
  assert(size>0);
  rewind(f);
  char *raw=(char *)malloc((size_t)size+1);
  assert(raw && fread(raw,1,(size_t)size,f)==(size_t)size);
  fclose(f);
  raw[size]=0;
  resetScreens(38,strstr(path,"sidebar")?150:112);
  vtInvalidate(&stream.grid);
  stream.grid.alt=false;
  int count=0;
  char *p=raw;
  while ((p=strstr(p,VT_BEGIN))!=NULL) {
    char *end=strstr(p,VT_END);
    assert(end);
    compareFrame(p,(size_t)(end+8-p),(size_t)(count*53%307+1));
    p=end+8;
    count++;
  }
  assert(count>30 && result.shifts>0);
  printf("PASS %s: %d synchronized frames, %d hardware scrolls\n",path,count,result.shifts);
  free(raw);
}

int main(int argc, char **argv) {
  check(RUN(2) HAN RUN(4) HAN RUN(6) "OK" RESET, RUN(2) HAN HAN "OK" RESET);
  check(RUN(1) HAN RUN(4) "gap", RUN(1) HAN "\033[3;4Hgap");
  check(RUN(1) ARROW RUN(2) "?", RUN(1) ARROW "\033[3;2H?");
  check(RUN(1) HAN RUN(3) BOLD HAN RUN(5) BOLD HAN RUN(7) "!",
        RUN(1) HAN BOLD HAN HAN "\033[22m!");
  check(RUN(1) "a" RESET "\033[3;2H\033[38;2;0;0;0m" BG "b",
        RUN(1) "a\033[38;2;0;0;0mb");
  check(RUN(1) "a" RESET "\033[3;2H" FG "\033[48;2;0;0;0mb",
        RUN(1) "a\033[48;2;0;0;0mb");
  check(RUN(1) "a" RUN(2) "\033[4mX", RUN(1) "a" RUN(2) "\033[4mX");
  check("\033]52;c;YWJj\007\033[?25h", "\033]52;c;YWJj\007\033[?25h");
  puts("PASS: 8 VT compaction and fragmentation cases");
  stream.write=collect;
  stream.viewport=viewport;
  testScroll();
  testFallback();
  puts("PASS: 12 directional scroll cases, overlays, attributes, resize, fallback and segmentation");
  for (int i=1;i<argc;i++) replay(argv[i]);
  vtSize(&stream.grid,0,0);
  return 0;
}
