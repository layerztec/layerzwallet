import React from 'react';
import { NativeScrollEvent, NativeSyntheticEvent, Platform, RefreshControl, StyleSheet, ViewStyle, View } from 'react-native';
import { GestureDetector, GestureType } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScrollViewMarker } from 'react-native-screens/experimental';

import { getNetworkPrimaryColor } from '@shared/constants/Colors';
import { RadialGradient } from './RadialGradient';

interface RadialGradientScreenProps {
  children: React.ReactNode;
  style?: ViewStyle;
  network?: string;
  scroll?: boolean;
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  refreshControl?: React.ReactElement<React.ComponentProps<typeof RefreshControl>>;
  /** Native gesture of the scroll view, for gestures that must relate to scrolling */
  scrollGesture?: GestureType;
  /**
   * iOS 26 fades the content that scrolls under the tab bar, over an area it sizes once. A scroll view that is first
   * laid out moved down the screen (Home's sheet after onboarding) gets that area as tall as the move, and the fade
   * then covers the whole content until the user scrolls.
   */
  noBottomScrollEdgeEffect?: boolean;
}

const RadialGradientScreen: React.FC<RadialGradientScreenProps> = ({ children, style, network = 'base', scroll = false, onScroll, refreshControl, scrollGesture, noBottomScrollEdgeEffect }) => {
  const primaryColor = getNetworkPrimaryColor(network);
  const colorList = [
    { offset: '0%', color: primaryColor, opacity: '1' },
    { offset: '100%', color: '#000000', opacity: '1' },
  ];

  const scrollView = (
    <Animated.ScrollView
      style={styles.scrollView}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      onScroll={onScroll}
      scrollEventThrottle={16}
      refreshControl={refreshControl}
    >
      <SafeAreaView style={[styles.safeArea, style]} edges={['top', 'left', 'right', 'bottom']}>
        {children}
      </SafeAreaView>
    </Animated.ScrollView>
  );

  const gestureScrollView = scrollGesture ? <GestureDetector gesture={scrollGesture}>{scrollView}</GestureDetector> : scrollView;

  return (
    <View style={styles.container}>
      <View style={styles.gradientWrapper}>
        <RadialGradient colorList={colorList} x="50%" y="-20.71%" rx="109.91%" ry="76.76%" />
      </View>
      {scroll ? (
        noBottomScrollEdgeEffect && Platform.OS === 'ios' ? (
          // The marker takes the scroll view as its only child: the detector adds no view of its own.
          <ScrollViewMarker style={styles.scrollView} scrollEdgeEffects={{ bottom: 'hidden' }}>
            {gestureScrollView}
          </ScrollViewMarker>
        ) : (
          gestureScrollView
        )
      ) : (
        <SafeAreaView style={[styles.safeArea, style]} edges={['top', 'left', 'right', 'bottom']}>
          {children}
        </SafeAreaView>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    position: 'relative',
  },
  gradientWrapper: {
    ...StyleSheet.absoluteFill,
    zIndex: 0,
  },
  safeArea: {
    flex: 1,
    backgroundColor: 'transparent',
    zIndex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
  },
});

export default RadialGradientScreen;
