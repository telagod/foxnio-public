#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

// The WKUserContentController retains its message handler for the lifetime
// of this WebView. Only the gateway's main frame may send requests.
@interface FoxnioImageExport : NSObject <WKScriptMessageHandlerWithReply, UIDocumentPickerDelegate>
@property(nonatomic, weak) WKWebView *webView;
@property(nonatomic) NSInteger port;
@property(nonatomic, copy) void (^saveReply)(id, NSString *);
@property(nonatomic, strong) NSURL *exportDirectory;
@end

@implementation FoxnioImageExport
- (BOOL)isAppMessage:(WKScriptMessage *)message {
    WKSecurityOrigin *origin = message.frameInfo.securityOrigin;
    return message.frameInfo.mainFrame && [origin.protocol isEqualToString:@"http"] &&
           [origin.host isEqualToString:@"127.0.0.1"] && origin.port == self.port &&
           [message.body isKindOfClass:NSString.class];
}

- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message
                 replyHandler:(void (^)(id, NSString *))reply {
    UIViewController *presenter = self.webView.window.rootViewController;
    if (![self isAppMessage:message] || self.saveReply || !presenter || presenter.presentedViewController ||
        [message.body length] > 7 * 1024 * 1024) {
        reply(@"failed", nil);
        return;
    }
    NSString *data = message.body;
    NSRange comma = [data rangeOfString:@","];
    NSArray *types = @[@"image/png", @"image/jpeg", @"image/webp", @"image/gif", @"image/avif", @"image/bmp", @"image/heic", @"image/heif"];
    if (comma.location == NSNotFound || ![types containsObject:[data substringToIndex:comma.location]]) {
        reply(@"failed", nil);
        return;
    }
    NSData *bytes = [[NSData alloc] initWithBase64EncodedString:[data substringFromIndex:NSMaxRange(comma)] options:0];
    if (!bytes.length || bytes.length > 5 * 1024 * 1024) {
        reply(@"failed", nil);
        return;
    }
    // Export a copy to the location the user chooses. The page never supplies a path.
    NSString *extension = [[data substringToIndex:comma.location] substringFromIndex:6];
    NSURL *directory = [NSFileManager.defaultManager.temporaryDirectory URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
    NSURL *source = [directory URLByAppendingPathComponent:[@"FOXNIO" stringByAppendingPathExtension:extension]];
    if (![NSFileManager.defaultManager createDirectoryAtURL:directory withIntermediateDirectories:NO attributes:nil error:nil] ||
        ![bytes writeToURL:source options:NSDataWritingAtomic error:nil]) {
        [NSFileManager.defaultManager removeItemAtURL:directory error:nil];
        reply(@"failed", nil);
        return;
    }
    self.exportDirectory = directory;
    self.saveReply = reply;
    UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc] initForExportingURLs:@[source] asCopy:YES];
    picker.delegate = self;
    picker.modalPresentationStyle = UIModalPresentationFullScreen;
    [presenter presentViewController:picker animated:YES completion:nil];
}

- (void)finishSave:(NSString *)result {
    [NSFileManager.defaultManager removeItemAtURL:self.exportDirectory error:nil];
    self.exportDirectory = nil;
    self.saveReply(result, nil);
    self.saveReply = nil;
}

- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
    [self finishSave:@"saved"];
}

- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller {
    [self finishSave:@"cancelled"];
}
@end

void foxnio_install_image_export(void *view, uint16_t port) {
    WKWebView *webView = (__bridge WKWebView *)view;
    FoxnioImageExport *handler = [[FoxnioImageExport alloc] init];
    handler.port = port;
    handler.webView = webView;
    [webView.configuration.userContentController addScriptMessageHandlerWithReply:handler contentWorld:WKContentWorld.pageWorld name:@"foxnioSaveImage"];
}
