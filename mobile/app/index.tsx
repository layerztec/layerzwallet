import { Redirect } from 'expo-router';
import React, { useContext } from 'react';

import { getRouteForStep } from '@/src/utils/navigationUtils';
import { InitializationContext } from '@shared/hooks/InitializationContext';

export default function IndexScreen() {
  const { step } = useContext(InitializationContext);

  // Handle the initial routing based on the initialization step
  return <Redirect href={getRouteForStep(step)} />;
}
