package main

import (
	"flag"
	"log"
	"path/filepath"
	"zcode/internal/overlay"
)

func main() {
	in := flag.String("in", "", "base PE")
	assets := flag.String("assets", ".build/rg", "asset directory")
	out := flag.String("out", "bin/slim-zcode.exe", "destination")
	flag.Parse()
	if err := overlay.Pack(*in, filepath.Join(*assets, "rg.exe"), *out); err != nil {
		log.Fatal(err)
	}
}
