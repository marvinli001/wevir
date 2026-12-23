// 来源 https://github.com/kuratlielia/uiarc/blob/869eddfb43d9ceb2f51a32478e909944ad494e8b/registry/components/slider/slider.tsx
// 来源提交 869eddfb43d9ceb2f51a32478e909944ad494e8b · MIT License · Copyright (c) 2026 Elia Kuratli

import { Slider as SliderPrimitive } from '@base-ui/react/slider';
import { withClasses } from './classes';
import styles from './slider.module.css';

function Slider({
  value,
  onValueChange,
  className,
  'aria-label': ariaLabel,
  ...props
}: Omit<SliderPrimitive.Root.Props, 'value' | 'onValueChange' | 'defaultValue'> & {
  value: number;
  onValueChange: (value: number) => void;
  'aria-label': string;
}) {
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      value={value}
      onValueChange={(next) => onValueChange(Array.isArray(next) ? (next[0] ?? value) : next)}
      thumbAlignment="edge"
      className={withClasses(styles.root, className)}
      {...props}
    >
      <SliderPrimitive.Control className={styles.control}>
        <SliderPrimitive.Track className={styles.track}>
          <SliderPrimitive.Indicator className={styles.fill} />
          <SliderPrimitive.Thumb aria-label={ariaLabel} className={styles.thumb} />
        </SliderPrimitive.Track>
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}

export { Slider };
