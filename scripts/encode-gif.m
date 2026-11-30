// QA-only native GIF encoder for captured CDP frames. Uses ImageIO.
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>

static int fail(NSString *message) { fprintf(stderr, "%s\n", message.UTF8String); return 1; }

int main(int argc, const char *argv[]) { @autoreleasepool {
  NSString *manifestPath = nil, *outputPath = nil;
  double fps = 12, startMs = 0, endMs = 1e9, speed = 1;
  int outWidth = 360;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--manifest") && i + 1 < argc) manifestPath = [NSString stringWithUTF8String:argv[++i]];
    else if (!strcmp(argv[i], "--output") && i + 1 < argc) outputPath = [NSString stringWithUTF8String:argv[++i]];
    else if (!strcmp(argv[i], "--fps") && i + 1 < argc) fps = atof(argv[++i]);
    else if (!strcmp(argv[i], "--width") && i + 1 < argc) outWidth = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--startMs") && i + 1 < argc) startMs = atof(argv[++i]);
    else if (!strcmp(argv[i], "--endMs") && i + 1 < argc) endMs = atof(argv[++i]);
    else if (!strcmp(argv[i], "--speed") && i + 1 < argc) speed = atof(argv[++i]);
    else return fail([NSString stringWithFormat:@"Unknown argument: %s", argv[i]]);
  }
  if (!manifestPath.length || !outputPath.length || fps <= 0 || outWidth < 16 || speed <= 0) return fail(@"Usage: encode-gif --manifest frames.json --output out.gif [--fps 12] [--width 360] [--startMs 0] [--endMs 9999] [--speed 1]");

  NSString *base = manifestPath.stringByDeletingLastPathComponent;
  NSError *error = nil;
  NSData *data = [NSData dataWithContentsOfFile:manifestPath options:0 error:&error];
  NSDictionary *root = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:&error] : nil;
  NSArray *raw = root[@"frames"];
  if (![raw isKindOfClass:NSArray.class] || raw.count < 2) return fail(@"Cannot read frame manifest");

  NSMutableArray<NSDictionary *> *frames = [NSMutableArray array];
  for (NSDictionary *f in raw) {
    if (![f[@"file"] isKindOfClass:NSString.class] || ![f[@"timestampMs"] isKindOfClass:NSNumber.class]) continue;
    [frames addObject:@{@"file": f[@"file"], @"ms": f[@"timestampMs"]}];
  }
  [frames sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) { return [a[@"ms"] compare:b[@"ms"]]; }];
  if (frames.count < 2) return fail(@"Too few frames");

  double lastMs = [frames.lastObject[@"ms"] doubleValue];
  double from = MAX(0, startMs / speed);
  double to = MIN(lastMs, endMs > 1e8 ? lastMs : endMs / speed);
  if (to <= from) return fail(@"Empty range");

  double stepMs = 1000.0 / fps;
  NSMutableArray<NSString *> *picks = [NSMutableArray array];
  NSUInteger cursor = 0;
  for (double tick = from; tick <= to; tick += stepMs) {
    while (cursor + 1 < frames.count && [frames[cursor + 1][@"ms"] doubleValue] <= tick) cursor++;
    NSString *file = frames[cursor][@"file"];
    if (![picks.lastObject isEqualToString:file]) [picks addObject:file];
  }
  if (picks.count < 2) return fail(@"Too few sampled frames");

  CGImageSourceRef firstSource = CGImageSourceCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:[base stringByAppendingPathComponent:picks[0]]], NULL);
  CGImageRef first = firstSource ? CGImageSourceCreateImageAtIndex(firstSource, 0, NULL) : NULL;
  if (firstSource) CFRelease(firstSource);
  if (!first) return fail(@"Cannot decode first frame");
  int outHeight = (int)llround((double)outWidth * (double)CGImageGetHeight(first) / (double)CGImageGetWidth(first));
  CGImageRelease(first);
  if (outHeight < 16) return fail(@"Bad output size");

  CGColorSpaceRef color = CGColorSpaceCreateDeviceRGB();
  CGContextRef context = CGBitmapContextCreate(NULL, outWidth, outHeight, 8, 0, color, kCGImageAlphaNoneSkipLast | kCGBitmapByteOrder32Big);
  CGColorSpaceRelease(color);
  if (!context) return fail(@"Cannot create bitmap context");

  NSURL *outputURL = [NSURL fileURLWithPath:outputPath];
  [[NSFileManager defaultManager] removeItemAtURL:outputURL error:nil];
  CGImageDestinationRef dest = CGImageDestinationCreateWithURL((__bridge CFURLRef)outputURL, CFSTR("com.compuserve.gif"), picks.count, NULL);
  if (!dest) return fail(@"Cannot create GIF destination");
  CGImageDestinationSetProperties(dest, (__bridge CFDictionaryRef)@{@"{GIF}": @{@"LoopCount": @0}});
  double delay = 1.0 / fps;
  NSUInteger written = 0;
  for (NSString *file in picks) { @autoreleasepool {
    CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:[base stringByAppendingPathComponent:file]], NULL);
    CGImageRef image = src ? CGImageSourceCreateImageAtIndex(src, 0, NULL) : NULL;
    if (src) CFRelease(src);
    if (!image) continue;
    CGContextSetInterpolationQuality(context, kCGInterpolationHigh);
    CGContextDrawImage(context, CGRectMake(0, 0, outWidth, outHeight), image);
    CGImageRelease(image);
    CGImageRef scaled = CGBitmapContextCreateImage(context);
    if (!scaled) continue;
    NSDictionary *props = @{@"{GIF}": @{@"DelayTime": @(delay), @"UnclampedDelayTime": @(delay)}};
    CGImageDestinationAddImage(dest, scaled, (__bridge CFDictionaryRef)props);
    CGImageRelease(scaled);
    written++;
  }}
  CGContextRelease(context);
  if (!CGImageDestinationFinalize(dest)) { CFRelease(dest); return fail(@"GIF finalize failed"); }
  CFRelease(dest);
  NSDictionary *attrs = [[NSFileManager defaultManager] attributesOfItemAtPath:outputPath error:nil];
  NSDictionary *result = @{@"status": @"ENCODED_GIF", @"file": outputPath, @"frames": @(written), @"fps": @(fps), @"width": @(outWidth), @"height": @(outHeight), @"durationSeconds": @((double)written / fps), @"bytes": attrs[NSFileSize] ?: @0, @"provenance": @"Real CDP screencast frames from a trusted-click playthrough, re-timed by the requested fps."};
  NSData *encoded = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
  printf("%s\n", [[[NSString alloc] initWithData:encoded encoding:NSUTF8StringEncoding] UTF8String]);
  return 0;
}}
