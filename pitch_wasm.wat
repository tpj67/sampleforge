(module
  (memory (export "memory") 1)
  (global $heap (mut i32) (i32.const 1024))

  (func (export "reset")
    (global.set $heap (i32.const 1024))
  )

  (func (export "alloc") (param $bytes i32) (result i32)
    (local $p i32)
    (local $next i32)
    (local $cap i32)
    (local $more i32)

    (local.set $p
      (i32.and
        (i32.add (global.get $heap) (i32.const 7))
        (i32.const -8)))
    (local.set $next
      (i32.and
        (i32.add (i32.add (local.get $p) (local.get $bytes)) (i32.const 7))
        (i32.const -8)))
    (local.set $cap
      (i32.mul (memory.size) (i32.const 65536)))

    (if (i32.gt_u (local.get $next) (local.get $cap))
      (then
        (local.set $more
          (i32.div_u
            (i32.add
              (i32.sub (local.get $next) (local.get $cap))
              (i32.const 65535))
            (i32.const 65536)))
        (if (i32.eq (memory.grow (local.get $more)) (i32.const -1))
          (then (return (i32.const 0))))))

    (global.set $heap (local.get $next))
    (local.get $p)
  )

  (func (export "render_fixed_pitch")
    (param $input i32)
    (param $in_len i32)
    (param $output i32)
    (param $norm i32)
    (param $out_len i32)
    (param $sample_rate i32)
    (param $start_sample f32)
    (param $end_sample f32)
    (param $speed f32)
    (param $pitch_ratio f32)
    (param $volume f32)

    (local $i i32)
    (local $hop i32)
    (local $grain i32)
    (local $g i32)
    (local $j i32)
    (local $si i32)
    (local $oi i32)
    (local $src_end f32)
    (local $grain_base f32)
    (local $local f32)
    (local $win f32)
    (local $src_pos f32)
    (local $frac f32)
    (local $a f32)
    (local $b f32)
    (local $smp f32)
    (local $addr i32)
    (local $normv f32)

    (local.set $i (i32.const 0))
    (block $zero_exit
      (loop $zero
        (br_if $zero_exit (i32.ge_s (local.get $i) (local.get $out_len)))
        (f32.store
          (i32.add (local.get $output) (i32.shl (local.get $i) (i32.const 2)))
          (f32.const 0))
        (f32.store
          (i32.add (local.get $norm) (i32.shl (local.get $i) (i32.const 2)))
          (f32.const 0))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $zero)))

    (if (i32.or
          (i32.or
            (i32.or (i32.eqz (local.get $input)) (i32.eqz (local.get $output)))
            (i32.eqz (local.get $norm)))
          (i32.or
            (i32.or (i32.lt_s (local.get $in_len) (i32.const 2)) (i32.le_s (local.get $out_len) (i32.const 0)))
            (i32.le_s (local.get $sample_rate) (i32.const 0))))
      (then return))

    (if (i32.or
          (f32.le (local.get $speed) (f32.const 0.001))
          (f32.le (local.get $pitch_ratio) (f32.const 0.001)))
      (then return))

    (local.set $hop (i32.div_s (local.get $sample_rate) (i32.const 45)))
    (if (i32.lt_s (local.get $hop) (i32.const 64))
      (then (local.set $hop (i32.const 64))))
    (local.set $grain (i32.div_s (local.get $sample_rate) (i32.const 10)))
    (if (i32.lt_s (local.get $grain) (i32.mul (local.get $hop) (i32.const 3)))
      (then (local.set $grain (i32.mul (local.get $hop) (i32.const 3)))))

    (local.set $src_end (local.get $end_sample))
    (if (f32.gt
          (local.get $src_end)
          (f32.convert_i32_s (i32.sub (local.get $in_len) (i32.const 2))))
      (then
        (local.set $src_end
          (f32.convert_i32_s (i32.sub (local.get $in_len) (i32.const 2))))))
    (if (f32.lt (local.get $start_sample) (f32.const 0))
      (then (local.set $start_sample (f32.const 0))))
    (if (f32.le (local.get $src_end) (local.get $start_sample))
      (then return))

    (local.set $g (i32.const 0))
    (block $grain_exit
      (loop $grain_loop
        (br_if $grain_exit (i32.ge_s (local.get $g) (local.get $out_len)))
        (local.set $grain_base
          (f32.add
            (local.get $start_sample)
            (f32.mul
              (f32.convert_i32_s (local.get $g))
              (local.get $speed))))
        (local.set $j (i32.const 0))

        (block $sample_exit
          (loop $sample_loop
            (br_if $sample_exit (i32.ge_s (local.get $j) (local.get $grain)))
            (br_if $sample_exit (i32.ge_s (i32.add (local.get $g) (local.get $j)) (local.get $out_len)))

            (local.set $local
              (f32.div
                (f32.convert_i32_s (local.get $j))
                (f32.convert_i32_s (i32.sub (local.get $grain) (i32.const 1)))))
            (local.set $win
              (if (result f32)
                (f32.lt (local.get $local) (f32.const 0.5))
                (then (f32.mul (local.get $local) (f32.const 2)))
                (else (f32.mul (f32.sub (f32.const 1) (local.get $local)) (f32.const 2)))))

            (if (f32.gt (local.get $win) (f32.const 0))
              (then
                (local.set $src_pos
                  (f32.add
                    (local.get $grain_base)
                    (f32.mul
                      (f32.convert_i32_s (local.get $j))
                      (local.get $pitch_ratio))))
                (br_if $sample_exit
                  (i32.or
                    (f32.lt (local.get $src_pos) (local.get $start_sample))
                    (f32.ge (local.get $src_pos) (local.get $src_end))))

                (local.set $si (i32.trunc_f32_s (local.get $src_pos)))
                (local.set $frac
                  (f32.sub
                    (local.get $src_pos)
                    (f32.convert_i32_s (local.get $si))))
                (local.set $a
                  (f32.load
                    (i32.add (local.get $input) (i32.shl (local.get $si) (i32.const 2)))))
                (local.set $b
                  (f32.load
                    (i32.add
                      (local.get $input)
                      (i32.shl (i32.add (local.get $si) (i32.const 1)) (i32.const 2)))))
                (local.set $smp
                  (f32.add
                    (local.get $a)
                    (f32.mul
                      (f32.sub (local.get $b) (local.get $a))
                      (local.get $frac))))
                (local.set $oi (i32.add (local.get $g) (local.get $j)))
                (local.set $addr
                  (i32.add (local.get $output) (i32.shl (local.get $oi) (i32.const 2))))
                (f32.store
                  (local.get $addr)
                  (f32.add
                    (f32.load (local.get $addr))
                    (f32.mul
                      (f32.mul (local.get $smp) (local.get $win))
                      (local.get $volume))))
                (local.set $addr
                  (i32.add (local.get $norm) (i32.shl (local.get $oi) (i32.const 2))))
                (f32.store
                  (local.get $addr)
                  (f32.add (f32.load (local.get $addr)) (local.get $win)))))

            (local.set $j (i32.add (local.get $j) (i32.const 1)))
            (br $sample_loop)))

        (local.set $g (i32.add (local.get $g) (local.get $hop)))
        (br $grain_loop)))

    (local.set $i (i32.const 0))
    (block $norm_exit
      (loop $norm_loop
        (br_if $norm_exit (i32.ge_s (local.get $i) (local.get $out_len)))
        (local.set $addr
          (i32.add (local.get $norm) (i32.shl (local.get $i) (i32.const 2))))
        (local.set $normv (f32.load (local.get $addr)))
        (if (f32.gt (local.get $normv) (f32.const 0.0001))
          (then
            (local.set $addr
              (i32.add (local.get $output) (i32.shl (local.get $i) (i32.const 2))))
            (f32.store
              (local.get $addr)
              (f32.div (f32.load (local.get $addr)) (local.get $normv)))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $norm_loop)))
  )
)
