// Every app that has media, not only the one macOS elects, and commands for the elected one.
// macOS drops the target of a command sent from here and gives it to the elected app, so nothing is sent to another.
// Built with the functions of mediaremote-adapter, whose own files stay as they came.
#import <AppKit/AppKit.h>
#import "MediaRemoteAdapter.h"
#import "adapter/commands.h"
#import "adapter/globals.h"
#import "adapter/keys.h"
#import "adapter/now_playing.h"
#import "private/MediaRemote.h"
#import "utility/helpers.h"

typedef Boolean (*SendToPlayer)(unsigned int command, NSDictionary *options, id path, unsigned int appOptions, dispatch_queue_t queue, void (^done)(unsigned int error, NSArray *statuses));
static const int64_t WAIT = 2 * NSEC_PER_SEC;
/// The exit code that tells the app to use the original stream.
static const int UNSUPPORTED = 3;
/// The exit code when the app asked for is not the elected one.
static const int NOT_ELECTED = 4;

static SendToPlayer sender(void) {
    CFBundleRef bundle = CFBundleGetBundleWithIdentifier(CFSTR("com.apple.MediaRemote"));
    return bundle ? (SendToPlayer)CFBundleGetFunctionPointerForName(bundle, CFSTR("MRMediaRemoteSendCommandToPlayer")) : NULL;
}
static void require(void) {
    MediaRemote *mr = g_mediaRemote;
    if (!sender() || !mr.getNowPlayingClients || !mr.getNowPlayingClient || !mr.nowPlayingClientGetBundleIdentifier || !mr.nowPlayingClientGetProcessIdentifier || !mr.getLocalOrigin ||
        !mr.nowPlayingPlayerPathCreate || !mr.getNowPlayingInfoForPlayer || !mr.getSupportedCommandsForPlayer || !mr.getPlaybackStateForPlayer) exit(UNSUPPORTED);
}
static NSArray *clients(void) {
    __block NSArray *found = nil;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    g_mediaRemote.getNowPlayingClients(g_serialdispatchQueue, ^(NSArray *list) { found = [list copy]; dispatch_semaphore_signal(done); });
    return dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, WAIT)) ? nil : found ?: @[];
}
/// The process that gets the media keys, or 0.
static int elected(void) {
    __block int pid = 0;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    g_mediaRemote.getNowPlayingClient(g_serialdispatchQueue, ^(id client) {
      if (client) pid = g_mediaRemote.nowPlayingClientGetProcessIdentifier(client);
      dispatch_semaphore_signal(done);
    });
    return dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, WAIT)) ? 0 : pid;
}
static id pathOf(id client) { return (__bridge_transfer id)g_mediaRemote.nowPlayingPlayerPathCreate(g_mediaRemote.getLocalOrigin(), client, nil); }

/// What one app plays, or nil without a title or an answer in time.
static NSMutableDictionary *sourceOf(id client) {
    MediaRemote *mr = g_mediaRemote;
    id path = pathOf(client);
    int pid = mr.nowPlayingClientGetProcessIdentifier(client);
    if (!path || pid <= 0) return nil;
    __block NSDictionary *info = nil;
    __block NSArray *commands = nil;
    __block unsigned int state = 0;
    dispatch_group_t group = dispatch_group_create();
    dispatch_group_enter(group);
    mr.getNowPlayingInfoForPlayer(path, true, g_serialdispatchQueue, ^(NSDictionary *result, id artwork) { info = [result copy]; dispatch_group_leave(group); });
    dispatch_group_enter(group);
    mr.getSupportedCommandsForPlayer(path, g_serialdispatchQueue, ^(NSArray *list) { commands = convertSupportedCommandsList(list); dispatch_group_leave(group); });
    dispatch_group_enter(group);
    mr.getPlaybackStateForPlayer(path, g_serialdispatchQueue, ^(unsigned int value) { state = value; dispatch_group_leave(group); });
    if (dispatch_group_wait(group, dispatch_time(DISPATCH_TIME_NOW, WAIT))) return nil;
    NSMutableDictionary *data = info ? convertNowPlayingInformation(info, false, false, false) : nil;
    if (![data[kMRATitle] isKindOfClass:NSString.class] || ![data[kMRATitle] length]) return nil;

    NSString *bundle = (__bridge NSString *)mr.nowPlayingClientGetBundleIdentifier(client), *parent = nil;
    if ([client respondsToSelector:@selector(parentApplicationBundleIdentifier)]) parent = [client performSelector:@selector(parentApplicationBundleIdentifier)];
    // Safari plays through a helper of its own: the parent is the app that people know.
    NSRunningApplication *app = parent ? [NSRunningApplication runningApplicationsWithBundleIdentifier:parent].firstObject : nil;
    if (!app) app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    data[@"id"] = [NSString stringWithFormat:@"%d", pid];
    data[@"bundleIdentifier"] = parent ?: bundle;
    data[@"app"] = app.localizedName;
    data[@"path"] = app.bundleURL.path;
    data[@"playing"] = @(state == 1);
    NSMutableArray *can = [NSMutableArray array];
    for (NSDictionary *c in commands) if ([c isKindOfClass:NSDictionary.class] && [c[@"enabled"] boolValue] && c[@"id"]) [can addObject:c[@"id"]];
    data[@"can"] = can;
    [data removeObjectForKey:kMRASupportedCommands];
    return data;
}

/// Prints one line per change: `{"type":"sources","list":[…]}`. A cover goes only when it is new.
void knotch_stream(void) {
    require();
    dispatch_queue_t work = dispatch_queue_create("knotch.media", DISPATCH_QUEUE_SERIAL);
    NSMutableDictionary<NSString *, NSData *> *covers = [NSMutableDictionary dictionary];
    __block NSString *last = nil;
    void (^publish)(void) = ^{
      NSArray *all = clients();
      if (!all) return;
      int first = elected();
      NSMutableArray *list = [NSMutableArray array];
      NSMutableSet *ids = [NSMutableSet set];
      for (id client in all) {
          NSMutableDictionary *data = sourceOf(client);
          if (!data) continue;
          NSString *key = data[@"id"];
          data[@"elected"] = @(key.intValue == first);
          [ids addObject:key];
          NSData *cover = data[kMRAArtworkData];
          if ([cover isKindOfClass:NSData.class] && [cover isEqual:covers[key]]) {
              [data removeObjectForKey:kMRAArtworkData];
              data[@"sameArtwork"] = @YES;
          } else covers[key] = [cover isKindOfClass:NSData.class] ? cover : nil;
          [list addObject:data];
      }
      for (NSString *key in covers.allKeys) if (![ids containsObject:key]) [covers removeObjectForKey:key];
      NSString *line = serializeJsonDictionarySafe(@{@"type" : @"sources", @"list" : list}, false);
      if (!line || [line isEqualToString:last]) return;
      last = line;
      printOut(line);
    };
    __block BOOL queued = NO, again = NO;
    // The first change of a burst is read at once, and the rest together when it is over.
    void (^changed)(void) = ^{
      dispatch_async(work, ^{
        if (queued) { again = YES; return; }
        queued = YES;
        publish();
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 80 * NSEC_PER_MSEC), work, ^{
          queued = NO;
          if (again) { again = NO; publish(); }
        });
      });
    };
    for (NSString *name in @[
             @"_MRMediaRemotePlayerNowPlayingInfoDidChangeNotification", @"_MRMediaRemotePlayerIsPlayingDidChangeNotification", @"_MRMediaRemotePlayerPlaybackStateDidChangeNotification",
             @"_MRMediaRemotePlayerSupportedCommandsDidChangeNotification", @"kMRMediaRemoteNowPlayingInfoDidChangeNotification", @"kMRMediaRemoteNowPlayingApplicationDidChangeNotification",
             @"kMRMediaRemoteNowPlayingApplicationIsPlayingDidChangeNotification", @"kMRMediaRemoteNowPlayingApplicationDidRegister", @"kMRMediaRemoteNowPlayingApplicationDidUnregister"])
        [NSNotificationCenter.defaultCenter addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *n) {
          if (getenv("KNOTCH_MEDIA_DEBUG")) fprintf(stderr, "%s\n", n.name.UTF8String);
          changed();
        }];
    [NSWorkspace.sharedWorkspace.notificationCenter addObserverForName:NSWorkspaceDidTerminateApplicationNotification object:nil queue:nil usingBlock:^(NSNotification *n) { changed(); }];
    // If the app dies without stopping this, there is nobody left to tell.
    dispatch_source_t parent = dispatch_source_create(DISPATCH_SOURCE_TYPE_PROC, getppid(), DISPATCH_PROC_EXIT, work);
    dispatch_source_set_event_handler(parent, ^{ exit(0); });
    dispatch_resume(parent);
    g_mediaRemote.registerForNowPlayingNotifications(g_serialdispatchQueue);
    dispatch_async(work, publish);
    CFRunLoopRun();
}

/// KNOTCH_MEDIA: "id command [seconds]".
void knotch_send(void) {
    require();
    NSArray<NSString *> *args = [@(getenv("KNOTCH_MEDIA") ?: "") componentsSeparatedByString:@" "];
    if (args.count < 2) exit(1);
    int pid = args[0].intValue;
    for (id client in clients()) {
        if (g_mediaRemote.nowPlayingClientGetProcessIdentifier(client) != pid) continue;
        id path = pathOf(client);
        NSDictionary *options = args.count > 2 ? @{@"kMRMediaRemoteOptionPlaybackPosition" : @(args[2].doubleValue)} : nil;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block unsigned int failure = 0;
        if (elected() != pid) exit(NOT_ELECTED);
        sender()(args[1].intValue, options, path, 0, g_serialdispatchQueue, ^(unsigned int error, NSArray *statuses) { failure = error; dispatch_semaphore_signal(done); });
        if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, WAIT)) || failure) exit(1);
        return;
    }
    exit(1);
}
