import React from 'react';

import { ActionButton } from './ui/ActionButton';

type PrimaryButtonProps = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  variant?: 'primary' | 'warm' | 'stop' | 'destructive';
};

export function PrimaryButton({
  label,
  onPress,
  disabled = false,
  loading = false,
  variant = 'primary',
}: PrimaryButtonProps): React.JSX.Element {
  return (
    <ActionButton
      label={label}
      onPress={onPress}
      disabled={disabled}
      loading={loading}
      variant={variant}
      size="lg"
      fullWidth
    />
  );
}
