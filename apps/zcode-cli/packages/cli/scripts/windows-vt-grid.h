/* Bounded, transactional VT shadow for OpenTUI's synchronized updates.
 * This header also builds without Windows headers in the replay tests. */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdbool.h>

#define VT_MAX_ROWS 256
#define VT_MAX_COLS 512
#define VT_CAP (1024u * 1024u)
#define VT_BEGIN "\033[?2026h"
#define VT_END "\033[?2026l"
#define VT_MARK 8
#define VT_RESET "\033[0m"
#define VT_INDEX 0x01000000u
#define VT_RGB 0x02000000u

typedef struct { uint32_t fg, bg, attrs; } VtStyle;
typedef struct {
  VtStyle style;
  unsigned char width, len, uncertain, cjk;
  char text[16];
} VtCell;
typedef struct { int y, x; bool visible; VtStyle style; } VtCursor;
typedef struct { int top, bottom, delta; } VtBand;
typedef struct {
  int rows, cols;
  bool valid, alt;
  VtCursor cursor;
  VtCell *curr, *next;
} VtGrid;
static const VtCell vtBlank = {{0,0,0},1,1,0,0," "};
static const VtStyle vtDefault = {0,0,0};

static void vtInvalidate(VtGrid *g) {
  g->valid = false;
  g->cursor.style = vtDefault;
  g->cursor.y = g->cursor.x = -1;
}
static bool vtSize(VtGrid *g, int rows, int cols) {
  if (rows == g->rows && cols == g->cols && g->curr) return true;
  free(g->curr);
  free(g->next);
  g->curr = g->next = NULL;
  vtInvalidate(g);
  g->rows = g->cols = 0;
  if (rows < 1 || rows > VT_MAX_ROWS || cols < 1 || cols > VT_MAX_COLS) return false;
  size_t count = (size_t)rows*cols;
  g->curr = (VtCell *)calloc(count,sizeof(VtCell));
  g->next = (VtCell *)calloc(count,sizeof(VtCell));
  if (!g->curr || !g->next) {
    free(g->curr); free(g->next);
    g->curr = g->next = NULL;
    return false;
  }
  g->rows = rows; g->cols = cols;
  return true;
}

static bool vtSgr(VtStyle *s, const int *a, int n) {
  for (int i=0; i<n; ++i) {
    int code = a[i];
    if (!code) *s = vtDefault;
    else if (code >= 1 && code <= 9) s->attrs |= 1u << code;
    else if (code >= 22 && code <= 29) {
      unsigned mask = code==22 ? 6u : code==25 ? 96u : 1u << (code-20);
      s->attrs &= ~mask;
    } else {
      uint32_t *color = (code>=40 && code<=49) || (code>=100 && code<=107) ? &s->bg : &s->fg;
      if (code==39 || code==49) *color=0;
      else if ((code>=30 && code<=37) || (code>=40 && code<=47))
        *color = VT_INDEX | (unsigned)(code%10);
      else if ((code>=90 && code<=97) || (code>=100 && code<=107))
        *color = VT_INDEX | (unsigned)(8+code%10);
      else if ((code==38 || code==48) && i+1<n) {
        int format=a[++i];
        if (format==5 && i+1<n && a[i+1]<=255) *color=VT_INDEX | (unsigned)a[++i];
        else if (format==2 && i+3<n && a[i+1]<=255 && a[i+2]<=255 && a[i+3]<=255) {
          *color=VT_RGB | (uint32_t)(a[i+1]<<16 | a[i+2]<<8 | a[i+3]);
          i+=3;
        } else return false;
      } else return false;
    }
  }
  return true;
}

static bool vtScalar(const char **ptr, const char *end, unsigned *u) {
  const char *p=*ptr;
  unsigned a=(unsigned char)*p++;
  if (a<32 || a==127 || (a>=128 && a<194) || a>244) return false;
  int n=a<128 ? 0 : a<224 ? 1 : a<240 ? 2 : 3;
  if (end-p<n) return false;
  unsigned v=n ? a & (63u>>n) : a;
  for (int i=0; i<n; i++) {
    unsigned c=(unsigned char)*p++;
    if ((c&192)!=128) return false;
    v=(v<<6)|(c&63);
  }
  if ((n==2 && v<2048) || (n==3 && v<65536) || (v>=0xd800 && v<=0xdfff) ||
      v>0x10ffff || (v>=128 && v<160)) return false;
  *ptr=p; *u=v;
  return true;
}

static bool vtChar(VtCell *cell, const char **ptr, const char *end) {
  const char *start=*ptr;
  unsigned u;
  if (!vtScalar(ptr,end,&u)) return false;
  bool cjk=(u>=0x3000 && u<=0x303f) || (u>=0x3400 && u<=0x9fff) ||
           (u>=0xff01 && u<=0xff60) || (u>=0x20000 && u<=0x3fffd);
  bool wide=cjk || (u>=0x3040 && u<=0x30ff) || (u>=0xac00 && u<=0xd7a3) ||
            (u>=0x1f300 && u<=0x1faff);
  if ((u>=0x300 && u<=0x36f) || (u>=0x200b && u<=0x200f) ||
      (u>=0xfe00 && u<=0xfe0f) || (u>=0x1f3fb && u<=0x1f3ff)) return false;
  cell->width=wide ? 2 : 1;
  cell->cjk=cjk;
  cell->uncertain=!(u<=126 || (u>=0x2500 && u<=0x257f) ||
                    (u>=0x4e00 && u<=0x9fff) || (u>=0x3000 && u<=0x303f) ||
                    (u>=0xff01 && u<=0xff60));
  while (*ptr<end && (unsigned char)**ptr>=128) {
    const char *next=*ptr;
    unsigned mark;
    if (!vtScalar(&next,end,&mark)) return false;
    if (mark<0x300 || mark>0x36f) break;
    if (next-start>16) return false;
    cell->uncertain=1;
    *ptr=next;
  }
  cell->len=(unsigned char)(*ptr-start);
  memcpy(cell->text,start,cell->len);
  return true;
}

// Replace whole glyphs, including an old wide glyph crossing either edge.
static void vtUnlink(VtCell *line, int x, int cols, VtCell blank) {
  if (line[x].width==2 && x+1<cols) line[x+1]=blank;
  if (!line[x].width && x && line[x-1].width==2) line[x-1]=blank;
}

static bool vtParse(VtGrid *g, const char *p, const char *end, VtCursor *c, bool *opaque) {
  while (p<end) {
    if (*p!='\033') {
      VtCell cell={0};
      if (!vtChar(&cell,&p,end) || c->y<0 || c->x<0 || c->x+cell.width>g->cols) return false;
      cell.style=c->style;
      VtCell *line=g->next+c->y*g->cols;
      VtCell blank=vtBlank;
      blank.style=c->style;
      vtUnlink(line,c->x,g->cols,blank);
      if (cell.width==2) {
        vtUnlink(line,c->x+1,g->cols,blank);
        VtCell tail={0};
        tail.style=c->style;
        line[c->x+1]=tail;
      }
      line[c->x]=cell;
      c->x+=cell.width;
      continue;
    }
    // Cursor paint settings in the startup frame do not change cells.
    // Pass this entire frame through, including both settings, in order.
    if (end-p>=13 && !memcmp(p,"\033]12;#",6) && p[12]=='\007') {
      for (int i=6;i<12;i++) if (!strchr("0123456789abcdefABCDEF",p[i]) || !p[i]) return false;
      p+=13; *opaque=true; continue;
    }
    if (end-p>=5 && !memcmp(p,"\033[",2) && p[2]>='0' && p[2]<='6' && p[3]==' ' && p[4]=='q') {
      p+=5; *opaque=true; continue;
    }
    if (end-p>=6 && !memcmp(p,"\033[?25",5) && (p[5]=='l'||p[5]=='h')) {
      c->visible=p[5]=='h'; p+=6; continue;
    }
    if (end-p<3 || *++p!='[') return false;
    ++p;
    int a[32], n=0;
    do {
      if (n==32) return false;
      a[n++]=(int)vtNumber(&p,end);
      if (p==end) return false;
      if (*p!=';') break;
      ++p;
    } while (true);
    char op=*p++;
    if (op=='H' && n<=2) {
      c->y=a[0] ? a[0]-1 : 0;
      c->x=n==2 && a[1] ? a[1]-1 : 0;
      if (c->y>=g->rows || c->x>=g->cols) return false;
    } else if (op=='m') {
      if (!vtSgr(&c->style,a,n)) return false;
    } else if (n==1 && ((op=='J' && a[0]==2) ||
               (op=='K' && (!a[0] || a[0]==2) && c->x>=0 && c->x<g->cols && c->y>=0))) {
      VtCell blank=vtBlank;
      blank.style=c->style;
      int from=op=='J' ? 0 : c->y*g->cols;
      int until=op=='J' ? g->rows*g->cols : from+g->cols;
      if (!a[0]) {
        vtUnlink(g->next+from,c->x,g->cols,blank);
        from+=c->x;
      }
      for (int i=from;i<until;i++) g->next[i]=blank;
      *opaque=true;
    } else return false;
  }
  return true;
}

typedef struct {
  char *data;
  size_t len;
  unsigned cjk;
  VtCursor cursor;
} VtOutput;

static void vtPut(VtOutput *b, const char *text, size_t n) {
  if (b->len+n<=VT_CAP) memcpy(b->data+b->len,text,n);
  b->len+=n;
}
#define VT_PUT(b,s) vtPut((b),(s),sizeof(s)-1)

static char *vtDigits(char *p, unsigned value) {
  if (value>=100) *p++=(char)('0'+value/100);
  if (value>=10) *p++=(char)('0'+value/10%10);
  *p++=(char)('0'+value%10);
  return p;
}
static char *vtParam(char *p, unsigned value) {
  *p++=';';
  return vtDigits(p,value);
}
static char *vtPaint(char *p, uint32_t color, int base) {
  if (!color) return vtParam(p,base+9);
  if ((color & VT_INDEX) && (color&255)<16) {
    unsigned idx=color&255;
    return vtParam(p,base + (idx>=8 ? 60 : 0) + (idx&7));
  }
  p=vtParam(p,base+8);
  if (color & VT_RGB) {
    p=vtParam(p,2);
    p=vtParam(p,(color>>16)&255);
    p=vtParam(p,(color>>8)&255);
  } else p=vtParam(p,5);
  return vtParam(p,color&255);
}

static size_t vtCodes(char *s, VtStyle from, VtStyle to, bool reset) {
  char *p=s+1;
  if (reset) {
    p=vtParam(p,0);
    from=vtDefault;
  }
  for (unsigned i=2; i<=9; ++i) {
    if (i==6) continue;
    unsigned mask=i==2 ? 6u : i==5 ? 96u : 1u<<i;
    if (from.attrs & ~to.attrs & mask) {
      p=vtParam(p,i+20);
      from.attrs&=~mask;
    }
  }
  for (unsigned i=1; i<=9; ++i)
    if (to.attrs & ~from.attrs & (1u<<i)) p=vtParam(p,i);
  if (from.fg!=to.fg) p=vtPaint(p,to.fg,30);
  if (from.bg!=to.bg) p=vtPaint(p,to.bg,40);
  s[0]='\033'; s[1]='[';
  *p++='m';
  return (size_t)(p-s);
}

static void vtSetStyle(VtOutput *b, VtStyle style) {
  VtStyle from=b->cursor.style;
  if (!memcmp(&from,&style,sizeof(style))) return;
  char delta[96], reset[96];
  size_t n=vtCodes(delta,from,style,false);
  if (n>4 && (from.attrs & ~style.attrs || (!style.fg && from.fg) || (!style.bg && from.bg))) {
    size_t z=vtCodes(reset,from,style,true);
    if (z<n) { vtPut(b,reset,z); b->cursor.style=style; return; }
  }
  vtPut(b,delta,n);
  b->cursor.style=style;
}

static void vtPosition(VtOutput *b, int row, int col) {
  if (b->cursor.x==col && b->cursor.y==row) return;
  char s[16]="\033[";
  char *p=vtDigits(s+2,row+1);
  p=vtParam(p,col+1);
  *p++='H';
  vtPut(b,s,(size_t)(p-s));
  b->cursor.y=row; b->cursor.x=col;
}

static bool vtEqual(const VtCell *a, const VtCell *b) {
  return !memcmp(a,b,sizeof(VtCell));
}

// Positive delta moves old rows down (SD), negative moves them up (SU).
// Check the whole screen, including the static sidebar and decorations.
static size_t vtRender(VtGrid *g, VtCursor end, VtBand band, char *output, size_t *len) {
  VtOutput b={output,0,0,g->cursor};
  VT_PUT(&b,VT_BEGIN "\033[?25l");
  if (band.delta) {
    char s[32]="\033[";
    char *p=vtDigits(s+2,band.top+1);
    p=vtParam(p,band.bottom+1);
    *p++='r'; *p++='\033'; *p++='[';
    p=vtDigits(p,(unsigned)abs(band.delta));
    *p++=band.delta>0 ? 'T' : 'S';
    VT_PUT(&b,VT_RESET);
    vtPut(&b,s,(size_t)(p-s));
    VT_PUT(&b,"\033[r");
    b.cursor.style=vtDefault;
    b.cursor.x=b.cursor.y=0;
  }
  for (int r=0; r<g->rows; ++r) {
    int old=r;
    if (band.delta && r>=band.top && r<=band.bottom) {
      old=r-band.delta;
      if (old<band.top || old>band.bottom) old=-1;
    }
    const VtCell *line=g->next+r*g->cols;
    const VtCell *base=old<0 ? NULL : g->curr+old*g->cols;
    if (base && !memcmp(line,base,g->cols*sizeof(*line))) continue;
    for (int x=0; x<g->cols; ++x) {
      const VtCell *cell=&line[x];
      if (!cell->width || vtEqual(cell,base ? &base[x] : &vtBlank)) continue;
      vtPosition(&b,r,x);
      vtSetStyle(&b,cell->style);
      vtPut(&b,cell->text,cell->len);
      b.cjk+=cell->cjk;
      b.cursor.x=cell->uncertain ? -1 : x+cell->width;
    }
  }
  vtSetStyle(&b,end.style);
  vtPosition(&b,end.y,end.x);
  if (end.visible) VT_PUT(&b,"\033[?25h");
  VT_PUT(&b,VT_END);
  *len=b.len;
  return b.len+16*b.cjk;
}

// Rank contiguous bands using per-row repaint weights. Compare every column
// instead of requiring equal row hashes, so moving thumbs, a selection and a
// stationary right pane contribute their actual repair penalty.
static int vtRowCost(const VtCell *a, const VtCell *b, int cols) {
  if (b && !memcmp(a,b,(size_t)cols*sizeof(*a))) return 0;
  int cost=0;
  bool gap=true;
  for (int x=0; x<cols; ++x) {
    if (!a[x].width) continue;
    if (vtEqual(a+x,b ? b+x : &vtBlank)) { gap=true; continue; }
    cost+=a[x].len+16*a[x].cjk+(gap ? 6 : 0);
    gap=false;
  }
  return cost;
}

static VtBand vtFindBand(const VtGrid *g) {
  int direct[VT_MAX_ROWS], exposed[VT_MAX_ROWS+1]={0};
  int best=0, changed=0;
  VtBand band={0};
  for (int y=0; y<g->rows; ++y) {
    const VtCell *row=g->next+y*g->cols;
    direct[y]=vtRowCost(row,g->curr+y*g->cols,g->cols);
    changed+=direct[y]!=0;
    exposed[y+1]=exposed[y]+direct[y]-vtRowCost(row,NULL,g->cols);
  }
  if (changed<3) return band;
  int limit=g->rows-4;
  if (limit>20) limit=20;
  for (int d=-limit; d<=limit; ++d) {
    if (!d) continue;
    int k=abs(d), first=(!g->alt && d<0) ? 1 : 0;
    // Traverse from the exposed edge. At each row choose to extend the
    // existing interval or start a new one with k fresh rows.
    int score=0, start=0;
    for (int i=first+k; i<g->rows; ++i) {
      int y=d>0 ? i : g->rows-1-i+first;
      int edge=d>0 ? exposed[y]-exposed[y-k] : exposed[y+k+1]-exposed[y+1];
      if (i==first+k || edge>score) { score=edge; start=y-d; }
      score+=direct[y]-vtRowCost(g->next+y*g->cols,g->curr+(y-d)*g->cols,g->cols);
      if (score>best) {
        best=score;
        band.top=d>0 ? start : y;
        band.bottom=d>0 ? y : start;
        band.delta=d;
      }
    }
  }
  return band;
}

// A failed parse never commits a partially interpreted frame. Require a full
// known image after an unsupported sequence or a geometry change.
static size_t vtFrame(VtGrid *g, const char *src, size_t n, char *out, char *trial) {
  size_t bytes=(size_t)g->cols*g->rows*sizeof(VtCell);
  VtCursor end=g->cursor;
  bool opaque=false;
  if (!g->curr || n<2*VT_MARK) return compactVt(src,n,out);
  if (g->valid) memcpy(g->next,g->curr,bytes);
  else memset(g->next,0,bytes);
  if (!vtParse(g,src+VT_MARK,src+n-VT_MARK,&end,&opaque)) {
    vtInvalidate(g);
    return compactVt(src,n,out);
  }
  if (!g->valid) {
    for (int i=0; i<g->cols*g->rows; ++i) {
      if (!g->next[i].len && (i%g->cols==0 || g->next[i-1].width!=2)) {
        vtInvalidate(g);
        return compactVt(src,n,out);
      }
    }
    opaque=true;
  }
  size_t len;
  if (opaque || end.y<0 || end.x<0 || end.x>=g->cols) len=compactVt(src,n,out);
  else {
    VtBand none={0};
    size_t direct=vtRender(g,end,none,out,&len);
    if (direct>=256) {
      VtBand band=vtFindBand(g);
      if (band.delta) {
        size_t trialLen;
        size_t cost=vtRender(g,end,band,trial,&trialLen);
        if (trialLen<=VT_CAP && cost+256<=direct && cost*5<=direct*4) {
          len=trialLen;
          memcpy(out,trial,len);
        }
      }
    }
    if (len>VT_CAP) len=compactVt(src,n,out);
  }
  VtCell *prev=g->curr;
  g->curr=g->next;
  g->next=prev;
  g->cursor=end;
  g->valid=true;
  return len;
}
