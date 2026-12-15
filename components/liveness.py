import numpy as np
import random


def generate_liveness_challenge():
    """Generates a random finger count challenge (1 to 4 fingers)."""
    return random.randint(1, 4)


def count_fingers(image_array):
    """
    Uses MediaPipe Hands to count raised fingers (Index, Middle, Ring, Pinky).
    Thumb is excluded to avoid handedness bugs.

    Thread-safe: creates a fresh detector per call (static_image_mode=True).

    Returns:
        int: finger count (0-4), or -1 if no hand detected.
    """
    import mediapipe as mp

    if image_array.dtype != np.uint8:
        image_array = image_array.astype(np.uint8)

    mp_hands = mp.solutions.hands
    with mp_hands.Hands(
        static_image_mode=True,
        max_num_hands=1,
        min_detection_confidence=0.5,
    ) as detector:
        results = detector.process(image_array)

    if not results.multi_hand_landmarks:
        return -1  # No hand detected

    hand_landmarks = results.multi_hand_landmarks[0]

    tip_ids = [
        mp_hands.HandLandmark.INDEX_FINGER_TIP,
        mp_hands.HandLandmark.MIDDLE_FINGER_TIP,
        mp_hands.HandLandmark.RING_FINGER_TIP,
        mp_hands.HandLandmark.PINKY_TIP,
    ]
    pip_ids = [
        mp_hands.HandLandmark.INDEX_FINGER_PIP,
        mp_hands.HandLandmark.MIDDLE_FINGER_PIP,
        mp_hands.HandLandmark.RING_FINGER_PIP,
        mp_hands.HandLandmark.PINKY_PIP,
    ]

    # Finger is raised when tip y-coord < pip y-coord (y increases downward in image)
    fingers = sum(
        1 for tip, pip in zip(tip_ids, pip_ids)
        if hand_landmarks.landmark[tip].y < hand_landmarks.landmark[pip].y
    )
    return fingers
