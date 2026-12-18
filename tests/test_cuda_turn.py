"""gpu_gate.cuda_turn: gpt4all CUDA work in one process never overlaps (GGML_ASSERT ggml-cuda.cu:415)."""
import threading
import time

from domvec import gpu_gate


def _max_inside(plant):
    gpu_gate.PLANT_NO_CUDA_LOCK[0] = plant
    inside, peak, lock = [0], [0], threading.Lock()

    def work():
        with gpu_gate.cuda_turn():
            with lock:
                inside[0] += 1; peak[0] = max(peak[0], inside[0])
            time.sleep(0.02)
            with lock:
                inside[0] -= 1

    ts = [threading.Thread(target=work) for _ in range(4)]
    [t.start() for t in ts]; [t.join() for t in ts]
    gpu_gate.PLANT_NO_CUDA_LOCK[0] = False
    return peak[0]


def test_one_at_a_time():
    assert _max_inside(plant=False) == 1


def test_planted_overlaps():  # the arm must be able to fail
    assert _max_inside(plant=True) > 1
