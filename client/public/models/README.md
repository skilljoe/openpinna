# Detection models for redaction suggestions

The redaction editor runs these models in the reviewer's own browser to suggest boxes. Nothing is
sent anywhere. Every suggestion is checked, corrected or removed by a person before rendering.

| File | What it finds | Source | SHA-256 |
| --- | --- | --- | --- |
| `blaze_face_short_range.tflite` | Faces (works best on faces that fill a fair part of the frame) | https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite | `b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f` |
| `efficientdet_lite0_int8.tflite` | People and screens (COCO classes person, tv, laptop, cell phone) | https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite | `0720bf247bd76e6594ea28fa9c6f7c5242be774818997dbbeffc4da460c723bb` |

Both are published by Google under the Apache License 2.0 (MediaPipe model cards). The browser
checks each file's SHA-256 against `client/src/lib/detect.ts` before loading it, so a changed
file is refused. Licence plates are not detected: no model here finds them reliably, so plates
are always marked by hand.
