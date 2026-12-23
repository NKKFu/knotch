#!/bin/zsh
# Measures a process's CPU, memory and wakeups: measure.sh PID seconds label
cpu() { ps -o cputime= -p $1 | awk -F'[:.]' '{print ($1*60+$2)+$3/100}' }
a=$(cpu $1); t=$EPOCHREALTIME; zmodload zsh/datetime; t=$EPOCHREALTIME
w=$(top -l 1 -pid $1 -stats idlew | tail -1 | tr -dc 0-9)
sleep $2
b=$(cpu $1); e=$EPOCHREALTIME; x=$(top -l 1 -pid $1 -stats idlew | tail -1 | tr -dc 0-9)
printf "%s: average CPU %.2f%%, wakeups %.1f/s, memory %s\n" "$3" $(( (b-a)/(e-t)*100 )) $(( (x-w)/(e-t) )) "$(footprint $1 2>/dev/null | awk '/phys_footprint:/{print $2,$3}')"
