# Install notes for task 16.2 (PSNR and SSIM)

Checked with scikit-image 0.26.0, numpy 2.5.5, CPython 3.13.

- **Wang et al. window.** `structural_similarity(..., win_size=11, gaussian_weights=True, sigma=1.5, use_sample_covariance=False, data_range=255, K1=0.01, K2=0.03)` matches a direct NumPy implementation of Wang et al. 2004 (normalized 11x11 Gaussian, sigma 1.5, valid region only) within 1e-9 on a random 24x28 image pair (`tests/test_eval_metrics.py::test_ssim_matches_wang_window`). The Gaussian filter radius is `int(3.5 * 1.5 + 0.5) = 5`, so the kernel has 11 taps, and the border crop is `(11 - 1) // 2 = 5`.
- **Known vectors pass.** Identical images give SSIM 1 (to 1e-12). Two constant images give `(2*c1*c2 + C1) / (c1^2 + c2^2 + C1)` with `C1 = 6.5025`. A constant offset `d` gives PSNR `10*log10(255^2 / d^2)`.
- **Minimum size.** `win_size=11` makes skimage raise its own `ValueError` for images with a side below 11. `ssim` checks first so the message is ours. An 11x11 image is accepted.
- **PSNR on identical images.** `psnr` returns `inf` explicitly (skimage would also return `inf` but emits a divide-by-zero RuntimeWarning on some versions, so the identical case is short-circuited).
- **Typing.** skimage 0.26.0 ships no type annotations, so the two calls carry `# type: ignore[no-untyped-call]` under mypy strict.
- **Rounding.** `to_luma` uses integer arithmetic, `(299R + 587G + 114B + 500) // 1000`, which rounds half up and is exact. This matches `Math.round` on the TypeScript side (for example `0.114 * 250 = 28.5` gives 29, where NumPy's `round` would give 28). Task 16.3's `quantize_gray16` must also round half up. Its shared vectors are in `packages/contracts/vectors/quantize.json`.
- **Nearest rank.** `percentile95` uses index `ceil(0.95 * n) - 1` of the sorted values, computed in integers as `(95 * n + 99) // 100`. An empty sequence raises `ValueError`.
