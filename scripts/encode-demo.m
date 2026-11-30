// QA-only native full-page JPEG-frame encoder. Uses macOS system frameworks.
#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>

static int fail(NSString *message) { fprintf(stderr,"%s\n",message.UTF8String); return 1; }
static CGImageRef frameImage(NSString *base, NSString *file) {
  NSURL *url=[NSURL fileURLWithPath:[base stringByAppendingPathComponent:file]];
  CGImageSourceRef source=CGImageSourceCreateWithURL((__bridge CFURLRef)url,NULL);
  if(!source)return NULL; CGImageRef image=CGImageSourceCreateImageAtIndex(source,0,NULL); CFRelease(source); return image;
}
int main(int argc,const char *argv[]) { @autoreleasepool {
  if(argc!=5||strcmp(argv[1],"--manifest")||strcmp(argv[3],"--output"))return fail(@"Usage: encode-demo --manifest /abs/frames.json --output /abs/demo.mp4");
  NSString *manifestPath=[NSString stringWithUTF8String:argv[2]],*outputPath=[NSString stringWithUTF8String:argv[4]],*base=manifestPath.stringByDeletingLastPathComponent;
  NSError *error=nil; NSData *data=[NSData dataWithContentsOfFile:manifestPath options:0 error:&error];
  NSDictionary *manifest=data?[NSJSONSerialization JSONObjectWithData:data options:0 error:&error]:nil; NSArray *frames=manifest[@"frames"];
  if(!frames||frames.count<2)return fail([NSString stringWithFormat:@"Cannot read native frame manifest: %@",error]);
  CGImageRef first=frameImage(base,frames[0][@"file"]); if(!first)return fail(@"First native JPEG cannot be decoded");
  size_t width=CGImageGetWidth(first),height=CGImageGetHeight(first);CGImageRelease(first);
  NSURL *output=[NSURL fileURLWithPath:outputPath];[[NSFileManager defaultManager] removeItemAtURL:output error:nil];
  AVAssetWriter *writer=[[AVAssetWriter alloc] initWithURL:output fileType:AVFileTypeMPEG4 error:&error];if(!writer)return fail(error.description);
  NSDictionary *settings=@{AVVideoCodecKey:AVVideoCodecTypeH264,AVVideoWidthKey:@(width),AVVideoHeightKey:@(height),AVVideoCompressionPropertiesKey:@{AVVideoAverageBitRateKey:@5000000,AVVideoProfileLevelKey:AVVideoProfileLevelH264HighAutoLevel,AVVideoMaxKeyFrameIntervalKey:@30}};
  AVAssetWriterInput *input=[AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:settings];input.expectsMediaDataInRealTime=NO;
  NSDictionary *attributes=@{(__bridge NSString *)kCVPixelBufferPixelFormatTypeKey:@(kCVPixelFormatType_32BGRA),(__bridge NSString *)kCVPixelBufferWidthKey:@(width),(__bridge NSString *)kCVPixelBufferHeightKey:@(height),(__bridge NSString *)kCVPixelBufferCGImageCompatibilityKey:@YES,(__bridge NSString *)kCVPixelBufferCGBitmapContextCompatibilityKey:@YES};
  AVAssetWriterInputPixelBufferAdaptor *adaptor=[AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:input sourcePixelBufferAttributes:attributes];
  if(![writer canAddInput:input])return fail(@"No H.264 writer input");[writer addInput:input];
  if(![writer startWriting])return fail(writer.error.description);[writer startSessionAtSourceTime:kCMTimeZero];int64_t lastMs=-1;
  for(NSDictionary *frame in frames) { @autoreleasepool {
    NSDate *deadline=[NSDate dateWithTimeIntervalSinceNow:30];while(!input.readyForMoreMediaData&&writer.status==AVAssetWriterStatusWriting&&deadline.timeIntervalSinceNow>0)[NSThread sleepForTimeInterval:.002];
    if(!input.readyForMoreMediaData||writer.status!=AVAssetWriterStatusWriting)return fail(writer.error.description?:@"Encoder timeout");
    CGImageRef image=frameImage(base,frame[@"file"]);if(!image||CGImageGetWidth(image)!=width||CGImageGetHeight(image)!=height)return fail(@"A captured frame is missing or has changed dimensions");
    CVPixelBufferRef pixel=NULL;if(CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault,adaptor.pixelBufferPool,&pixel)!=kCVReturnSuccess)return fail(@"Cannot allocate native encoder pixel buffer");
    CVPixelBufferLockBaseAddress(pixel,0);CGColorSpaceRef color=CGColorSpaceCreateDeviceRGB();
    CGContextRef context=CGBitmapContextCreate(CVPixelBufferGetBaseAddress(pixel),width,height,8,CVPixelBufferGetBytesPerRow(pixel),color,kCGImageAlphaPremultipliedFirst|kCGBitmapByteOrder32Little);CGColorSpaceRelease(color);
    if(!context)return fail(@"Cannot create native encoder bitmap context");CGContextDrawImage(context,CGRectMake(0,0,width,height),image);CGContextRelease(context);CGImageRelease(image);
    int64_t ms=MAX(lastMs+1,(int64_t)llround(MAX(0,[frame[@"timestampMs"] doubleValue])));BOOL appended=[adaptor appendPixelBuffer:pixel withPresentationTime:CMTimeMake(ms,1000)];CVPixelBufferUnlockBaseAddress(pixel,0);CVPixelBufferRelease(pixel);if(!appended)return fail(writer.error.description);lastMs=ms;
  }}
  double durationMs=MAX((double)lastMs+100,[manifest[@"durationMs"] doubleValue]);[writer endSessionAtSourceTime:CMTimeMake((int64_t)llround(durationMs),1000)];[input markAsFinished];
  dispatch_semaphore_t done=dispatch_semaphore_create(0);[writer finishWritingWithCompletionHandler:^{dispatch_semaphore_signal(done);}];if(dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,90*NSEC_PER_SEC))||writer.status!=AVAssetWriterStatusCompleted)return fail(writer.error.description?:@"MP4 did not finish");
  AVURLAsset *asset=[AVURLAsset URLAssetWithURL:output options:nil];double actualDuration=CMTimeGetSeconds(asset.duration);
  AVAssetImageGenerator *generator=[[AVAssetImageGenerator alloc] initWithAsset:asset];generator.appliesPreferredTrackTransform=YES;
  CGImageRef poster=[generator copyCGImageAtTime:kCMTimeZero actualTime:NULL error:&error];NSString *posterName=@"video-first-frame.png";
  if(poster){NSURL *posterURL=[NSURL fileURLWithPath:[base stringByAppendingPathComponent:posterName]];CGImageDestinationRef target=CGImageDestinationCreateWithURL((__bridge CFURLRef)posterURL,CFSTR("public.png"),1,NULL);if(target){CGImageDestinationAddImage(target,poster,NULL);CGImageDestinationFinalize(target);CFRelease(target);}CGImageRelease(poster);}
  NSDictionary *attrs=[[NSFileManager defaultManager] attributesOfItemAtPath:outputPath error:nil];
  NSDictionary *result=@{@"status":@"ENCODED_MP4",@"file":outputPath,@"frames":@(frames.count),@"durationSeconds":@(actualDuration),@"width":@(width),@"height":@(height),@"codec":@"H.264",@"bytes":attrs[NSFileSize]?:@0,@"poster":posterName,@"provenance":@"Native full-page CDP JPEGs with recorded timestamps, encoded by macOS AVFoundation. Not a phone recording or FPS benchmark."};
  NSData *encoded=[NSJSONSerialization dataWithJSONObject:result options:0 error:nil];printf("%s\n",[[[NSString alloc] initWithData:encoded encoding:NSUTF8StringEncoding] UTF8String]);return 0;
}}
