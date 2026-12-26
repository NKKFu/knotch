#!/usr/bin/perl
# macOS answers about media only to its own programs, and perl is one: it loads the framework and calls one function.
# media.pl <framework binary> stream | send <id> <command> [seconds]
use strict; use warnings; use DynaLoader;
my ($library, $name, @rest) = @ARGV;
die "stream or send\n" unless defined $name && $name =~ /^(stream|send)$/;
$ENV{KNOTCH_MEDIA} = join ' ', @rest;
my $handle = DynaLoader::dl_load_file($library, 0) or die "Cannot load $library\n";
my $symbol = DynaLoader::dl_find_symbol($handle, "knotch_$name") or exit 3;
DynaLoader::dl_install_xsub('main::call', $symbol);
call();
