// Loaded on Electron's main thread only while checking for macOS updates.
// Sparkle owns download, signature verification, extraction, swap and relaunch.
// The existing Settings window is the user driver. Never call into V8 from XPC.
#import <Sparkle/Sparkle.h>

typedef void (^Choice)(SPUUserUpdateChoice);
@interface KnotchUpdater : NSObject <SPUUserDriver, SPUUpdaterDelegate>
@property(nonatomic, strong) SPUUpdater *updater;
@property(nonatomic, copy) NSString *status;
@property(nonatomic, copy) NSString *filename;
@property(nonatomic, copy) Choice reply;
@property(nonatomic, copy) void (^cancel)(void);
@property(nonatomic) uint64_t received;
@property(nonatomic) uint64_t expected;
@end

@implementation KnotchUpdater

- (void)fail:(NSError *)error {
    NSLog(@"Knotch Sparkle error %@ %ld: %@", error.domain, (long)error.code, error.localizedDescription);
    self.status = @"failed";
    self.reply = nil;
    self.cancel = nil;
}

- (void)check {
    if (self.reply != nil) return;
    if (!self.updater) {
        NSBundle *bundle = NSBundle.mainBundle;
        SPUUpdater *updater = [[SPUUpdater alloc] initWithHostBundle:bundle applicationBundle:bundle userDriver:self delegate:self];
        NSError *error = nil;
        if (![updater startUpdater:&error]) { [self fail:error]; return; }
        self.updater = updater;
    }
    if (!self.updater.canCheckForUpdates) { self.status = @"failed"; return; }
    self.status = @"checking";
    [self.updater checkForUpdates];
}

// Use one scheduler. Knotch controls delays, opt-out and download policy.
- (BOOL)updater:(SPUUpdater *)updater mayPerformUpdateCheck:(SPUUpdateCheck)check error:(NSError **)error {
    return check == SPUUpdateCheckUpdates;
}
- (void)showUpdatePermissionRequest:(SPUUpdatePermissionRequest *)request reply:(void (^)(SUUpdatePermissionResponse *))reply {
    reply([[SUUpdatePermissionResponse alloc] initWithAutomaticUpdateChecks:NO sendSystemProfile:NO]);
}
- (void)showUserInitiatedUpdateCheckWithCancellation:(void (^)(void))cancellation { self.cancel = cancellation; }

- (void)showUpdateFoundWithAppcastItem:(SUAppcastItem *)item state:(SPUUserUpdateState *)state reply:(Choice)reply {
    self.cancel = nil;
    if (item.signingValidationStatus != SPUAppcastSigningValidationStatusSucceeded || item.informationOnlyUpdate ||
        ![item.installationType isEqualToString:@"application"] || ![item.fileURL.lastPathComponent isEqualToString:self.filename]) {
        self.status = @"failed";
        reply(SPUUserUpdateChoiceDismiss);
        return;
    }
    // A resumed installer may relaunch immediately on acceptance. Only expose
    // that reply to the install operation, never the background download.
    self.reply = reply;
    NSString *stage = state.stage == SPUUserUpdateStageInstalling ? @"ready" : @"available";
    self.status = [NSString stringWithFormat:@"%@:%@", stage, item.versionString];
}

- (BOOL)updater:(SPUUpdater *)updater shouldDownloadReleaseNotesForUpdate:(SUAppcastItem *)item { return NO; }
- (void)showUpdateReleaseNotesWithDownloadData:(SPUDownloadData *)downloadData {}
- (void)showUpdateReleaseNotesFailedToDownloadWithError:(NSError *)error {}
- (void)showUpdateNotFoundWithError:(NSError *)error acknowledgement:(void (^)(void))acknowledge {
    self.status = @"current";
    self.cancel = nil;
    acknowledge();
}
- (void)showUpdaterError:(NSError *)error acknowledgement:(void (^)(void))acknowledge {
    [self fail:error];
    acknowledge();
}
- (void)updater:(SPUUpdater *)updater didAbortWithError:(NSError *)error {
    if (![self.status isEqualToString:@"failed"] && error.code != SUNoUpdateError) [self fail:error];
}

- (void)showDownloadInitiatedWithCancellation:(void (^)(void))cancellation {
    self.received = self.expected = 0;
    self.cancel = cancellation;
}
- (void)showDownloadDidReceiveExpectedContentLength:(uint64_t)length { self.expected = length; }
- (void)showDownloadDidReceiveDataOfLength:(uint64_t)length {
    self.received += length;
    if (self.expected) {
        unsigned int percent = (unsigned int)MIN(95.0, 95.0 * self.received / self.expected);
        self.status = [NSString stringWithFormat:@"downloading:%u", percent];
    }
}
- (void)showDownloadDidStartExtractingUpdate { self.cancel = nil; self.status = @"downloading:95"; }
- (void)showExtractionReceivedProgress:(double)progress {
    self.status = [NSString stringWithFormat:@"downloading:%d", 95 + (int)(4 * progress)];
}
- (void)showReadyToInstallAndRelaunch:(Choice)reply {
    self.reply = reply;
    self.status = @"ready";
}
- (void)showInstallingUpdateWithApplicationTerminated:(BOOL)terminated retryTerminatingApplication:(void (^)(void))retry {
    self.status = @"installing";
}
- (void)showUpdateInstalledAndRelaunched:(BOOL)relaunched acknowledgement:(void (^)(void))acknowledge { acknowledge(); }
- (void)dismissUpdateInstallation { self.cancel = nil; self.reply = nil; }
@end

static KnotchUpdater *driver;

void knotchSparkleCheck(const char *filename) {
    if (!driver) driver = [KnotchUpdater new];
    driver.filename = [NSString stringWithUTF8String:filename];
    [driver check];
}

const char *knotchSparkleStatus(void) {
    return driver.status.UTF8String;
}

int knotchSparkleAccept(int install) {
    NSString *stage = [driver.status componentsSeparatedByString:@":"].firstObject;
    if (!driver.reply || ![stage isEqualToString:(install ? @"ready" : @"available")]) return 0;
    Choice reply = driver.reply;
    driver.reply = nil;
    driver.status = install ? @"installing" : @"downloading:0";
    reply(SPUUserUpdateChoiceInstall);
    return 1;
}

void knotchSparkleCancel(void) {
    void (^cancel)(void) = driver.cancel;
    Choice reply = driver.reply;
    driver.cancel = nil;
    driver.reply = nil;
    driver.status = @"failed";
    if (cancel) cancel();
    else if (reply) reply(SPUUserUpdateChoiceDismiss);
}
