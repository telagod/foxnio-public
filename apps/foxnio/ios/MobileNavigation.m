#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

// The WKUserContentController retains its message handler for the lifetime
// of this WebView. Only the gateway's main frame may send requests.
@interface FoxnioNavigation : NSObject <WKScriptMessageHandler, WKScriptMessageHandlerWithReply, UITabBarDelegate, UIDocumentPickerDelegate>
@property(nonatomic, weak) WKWebView *webView;
@property(nonatomic, strong) UITabBar *bar;
@property(nonatomic) NSInteger port;
@property(nonatomic, copy) void (^saveReply)(id, NSString *);
@property(nonatomic, strong) NSURL *exportDirectory;
@end

static UIColor *themeColor(NSNumber *value) {
    NSUInteger rgb = value.unsignedIntegerValue;
    return [UIColor colorWithRed:((rgb >> 16) & 255) / 255.0
                           green:((rgb >> 8) & 255) / 255.0
                            blue:(rgb & 255) / 255.0
                           alpha:1];
}

@implementation FoxnioNavigation
- (BOOL)isAppMessage:(WKScriptMessage *)message {
    WKSecurityOrigin *origin = message.frameInfo.securityOrigin;
    return message.frameInfo.mainFrame && [origin.protocol isEqualToString:@"http"] &&
           [origin.host isEqualToString:@"127.0.0.1"] && origin.port == self.port &&
           [message.body isKindOfClass:NSString.class];
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    if (![self isAppMessage:message] || [message.body length] > 1024) return;
    NSData *bytes = [message.body dataUsingEncoding:NSUTF8StringEncoding];
    NSDictionary *state = [NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil];
    if (![state isKindOfClass:NSDictionary.class]) return;
    UITabBar *bar = self.bar;
    if (![state[@"visible"] isKindOfClass:NSNumber.class] || ![state[@"visible"] boolValue]) {
        bar.hidden = YES;
        return;
    }
    NSArray *labels = state[@"labels"];
    if (![labels isKindOfClass:NSArray.class] || labels.count != bar.items.count) return;
    for (id label in labels) if (![label isKindOfClass:NSString.class]) return;
    for (NSString *key in @[@"selected", @"dark", @"background", @"foreground", @"accent"]) {
        if (![state[key] isKindOfClass:NSNumber.class]) return;
    }
    NSUInteger selected = [state[@"selected"] unsignedIntegerValue];
    if (selected >= labels.count) return;

    bar.overrideUserInterfaceStyle = [state[@"dark"] boolValue] ? UIUserInterfaceStyleDark : UIUserInterfaceStyleLight;
    UITabBarAppearance *appearance = [[UITabBarAppearance alloc] init];
    [appearance configureWithOpaqueBackground];
    appearance.backgroundColor = themeColor(state[@"background"]);
    bar.standardAppearance = appearance;
    if (@available(iOS 15.0, *)) bar.scrollEdgeAppearance = appearance;
    bar.tintColor = themeColor(state[@"accent"]);
    bar.unselectedItemTintColor = themeColor(state[@"foreground"]);
    for (NSUInteger i = 0; i < labels.count; ++i) bar.items[i].title = labels[i];
    bar.selectedItem = bar.items[selected];
    [self.webView bringSubviewToFront:bar];
    bar.hidden = NO;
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

- (void)tabBar:(UITabBar *)tabBar didSelectItem:(UITabBarItem *)item {
    NSString *script = [NSString stringWithFormat:
        @"window.dispatchEvent(new CustomEvent('foxnio:navigate',{detail:%ld}))", (long)item.tag];
    [self.webView evaluateJavaScript:script completionHandler:nil];
}
@end

void foxnio_install_navigation(void *view, uint16_t port) {
    WKWebView *webView = (__bridge WKWebView *)view;
    FoxnioNavigation *navigation = [[FoxnioNavigation alloc] init];
    navigation.port = port;
    navigation.webView = webView;
    UITabBar *bar = [[UITabBar alloc] init];
    bar.hidden = YES;
    bar.delegate = navigation;
    navigation.bar = bar;
    NSMutableArray *items = [NSMutableArray array];
    for (NSString *symbol in @[@"bubble.left", @"rectangle.split.2x1", @"square.grid.2x2", @"slider.horizontal.3"]) {
        UITabBarItem *item = [[UITabBarItem alloc] initWithTitle:nil image:[UIImage systemImageNamed:symbol] tag:items.count];
        [items addObject:item];
    }
    bar.items = items;
    bar.translatesAutoresizingMaskIntoConstraints = NO;
    [webView addSubview:bar];
    [NSLayoutConstraint activateConstraints:@[
        [bar.leadingAnchor constraintEqualToAnchor:webView.leadingAnchor],
        [bar.trailingAnchor constraintEqualToAnchor:webView.trailingAnchor],
        [bar.bottomAnchor constraintEqualToAnchor:webView.bottomAnchor],
        [bar.topAnchor constraintEqualToAnchor:webView.safeAreaLayoutGuide.bottomAnchor constant:-49],
    ]];
    [webView.configuration.userContentController addScriptMessageHandler:navigation name:@"foxnioNavigation"];
    [webView.configuration.userContentController addScriptMessageHandlerWithReply:navigation contentWorld:WKContentWorld.pageWorld name:@"foxnioSaveImage"];
    [webView evaluateJavaScript:@"window.dispatchEvent(new Event('foxnio:native-ready'))" completionHandler:nil];
}
