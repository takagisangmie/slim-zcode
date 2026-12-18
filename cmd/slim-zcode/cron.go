package main

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"zcode/internal/security"
)

// Numeric five-field cron, with lists, ranges and steps. Sunday = 0 or 7.
func fieldMatch(field string, value, lo, hi int) (bool, error) {
	found := false
	for _, item := range strings.Split(field, ",") {
		part, stepText, stepSpecified := strings.Cut(item, "/")
		step := 1
		var e error
		if stepSpecified {
			step, e = strconv.Atoi(stepText)
			if e != nil || step < 1 {
				return false, errors.New("invalid cron step")
			}
		}
		start, end := lo, hi
		if part != "*" {
			x, y, span := strings.Cut(part, "-")
			start, e = strconv.Atoi(x)
			if e != nil {
				return false, e
			}
			if span {
				end, e = strconv.Atoi(y)
				if e != nil {
					return false, e
				}
			} else if !stepSpecified {
				end = start
			}
		}
		if start < lo || end > hi || start > end {
			return false, errors.New("cron field out of range")
		}
		if value >= start && value <= end && (value-start)%step == 0 {
			found = true
		}
		if hi == 7 && value == 0 && end == 7 && (7-start)%step == 0 {
			found = true
		}
	}
	return found, nil
}
func matches(expr string, now time.Time) (bool, error) {
	fields := strings.Fields(expr)
	if len(fields) != 5 {
		return false, errors.New("expected minute hour day month weekday")
	}
	var hit [5]bool
	for i, v := range []int{now.Minute(), now.Hour(), now.Day(), int(now.Month()), int(now.Weekday())} {
		ok, e := fieldMatch(fields[i], v, []int{0, 0, 1, 1, 0}[i], []int{59, 23, 31, 12, 7}[i])
		if e != nil {
			return false, e
		}
		hit[i] = ok
	}
	day := hit[2] && hit[4]
	if !strings.HasPrefix(fields[2], "*") && !strings.HasPrefix(fields[4], "*") {
		day = hit[2] || hit[4]
	}
	return hit[0] && hit[1] && hit[3] && day, nil
}
func (a *app) tick(ctx context.Context, now time.Time) error {
	stamp := now.UTC().Format("200601021504")
	for _, id := range names(a.session.Jobs) {
		job := a.session.Jobs[id]
		if job == nil || job["last"] == stamp {
			continue
		}
		due, e := matches(str(job, "cron"), now)
		if e != nil {
			return e
		}
		if !due {
			continue
		}
		job["last"] = stamp
		if e = a.save(); e != nil {
			return e
		}
		// Scheduled text is always a model prompt. Never interpret slash commands.
		m, e := a.message("Scheduled task " + id + "\n" + str(job, "prompt"))
		if e != nil {
			return e
		}
		a.session.Messages = append(a.session.Messages, m)
		reply, e := a.loop(ctx)
		fmt.Println(plain(security.Redact(reply)))
		if err := errors.Join(e, a.hook(ctx, "Stop", Object{"result": reply}), a.save()); err != nil {
			return err
		}
	}
	return nil
}
func (a *app) cron(ctx context.Context) error {
	if a.client.BaseURL == "" {
		return errors.New("configure model endpoint first")
	}
	a.ask = nil
	for len(a.session.Jobs) > 0 {
		if e := a.tick(ctx, time.Now()); e != nil {
			return e
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(time.Until(time.Now().Truncate(time.Minute).Add(time.Minute))):
		}
	}
	return nil
}
