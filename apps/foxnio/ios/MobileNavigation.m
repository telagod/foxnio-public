#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

// The WKUserContentController retains its message handler for the lifetime
// of this WebView. Only the gateway's main frame can update the tab bar.
@interface FoxnioNavigation : NSObject <WKScriptMessageHandler, UITabBarDelegate>
@property(nonatomic, weak) WKWebView *webView;
@property(nonatomic, strong) UITabBar *bar;
@property(nonatomic) NSInteger port;
@end

static UIColor *themeColor(NSNumber *value) {
    NSUInteger rgb = value.unsignedIntegerValue;
    return [UIColor colorWithRed:((rgb >> 16) & 255) / 255.0
                           green:((rgb >> 8) & 255) / 255.0
                            blue:(rgb & 255) / 255.0
                           alpha:1];
}

@implementation FoxnioNavigation
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    WKSecurityOrigin *origin = message.frameInfo.securityOrigin;
    if (!message.frameInfo.mainFrame || ![origin.protocol isEqualToString:@"http"] ||
        ![origin.host isEqualToString:@"127.0.0.1"] || origin.port != self.port) return;
    if (![message.body isKindOfClass:NSString.class] || [message.body length] > 1024) return;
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
    [webView evaluateJavaScript:@"window.dispatchEvent(new Event('foxnio:native-ready'))" completionHandler:nil];
}
