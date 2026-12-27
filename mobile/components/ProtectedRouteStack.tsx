import React from 'react';
import { Stack, useRouter, useSegments } from 'expo-router';
import { useAuthState } from '@/src/hooks/AuthStateContext';
import { useBiometricModal } from '@/src/hooks/useBiometricModal';
import { isInMainApp } from '@/src/utils/navigationUtils';

const DefaultNavigatorOptions = {
  headerTitle: '',
  headerTintColor: '#fff',
  headerBackButtonDisplayMode: 'minimal',
  headerTransparent: true,
  headerBackImageSource: require('@/assets/images/ui/headerBackImage.png'),
  gestureEnabled: true,
  gestureDirection: 'horizontal',
  animationDuration: 350,
} as const;

export function ProtectedRouteStack() {
  const { isAuthenticated, isInitialized, isBiometricEnabled } = useAuthState();
  const segments = useSegments();

  useBiometricModal();

  // Determine if user has ever been to main app screens (indicates they've authenticated before)
  const userInMainApp = isInMainApp(segments);

  // User has completed initial auth if they're currently in main app or have been there before
  const hasCompletedInitialAuth = userInMainApp;

  // Extract guard conditions for clarity
  // Show fullscreen biometric login only on first authentication attempt (never been to main app)
  const shouldShowBiometricLogin = isBiometricEnabled && isInitialized && !isAuthenticated && !hasCompletedInitialAuth;
  // Show main app if biometrics are disabled, user is authenticated, or user has been to main app before
  // Must also check isInitialized to prevent showing main app before initialization completes (e.g. on fresh install)
  const shouldShowMainApp = isInitialized && (!isBiometricEnabled || isAuthenticated || hasCompletedInitialAuth);

  return (
    <Stack
      screenOptions={{
        ...DefaultNavigatorOptions,
        fullScreenGestureEnabled: true,
      }}
    >
      {/* Onboarding and setup screens - shown when app is not initialized */}
      <Stack.Protected guard={!isInitialized}>
        <Stack.Screen name="index" options={{ headerShown: false, title: 'Index' }} />
        <Stack.Screen
          name="onboarding/intro"
          options={{
            headerTitle: '',
            headerTransparent: true,
            animation: 'fade',
            animationDuration: 300,
          }}
        />
        <Stack.Screen name="onboarding/wallet-unreadable" options={{ headerShown: false, animation: 'fade', gestureEnabled: false }} />
        <Stack.Screen
          name="onboarding/create-wallet-intro"
          options={{
            ...DefaultNavigatorOptions,
          }}
        />
        <Stack.Screen
          name="onboarding/tos"
          options={{
            headerShown: false,
            animation: 'slide_from_right',
            gestureEnabled: false,
          }}
        />
        <Stack.Screen
          name="onboarding/verifying-rgb-backup"
          options={{
            headerShown: false,
            animation: 'slide_from_right',
            gestureEnabled: false,
          }}
        />
        <Stack.Screen
          name="onboarding/import-wallet"
          options={{
            headerTitle: 'Enter seed phrase',
            headerTitleStyle: {
              fontFamily: 'Inter',
              fontWeight: '400',
              fontSize: 24,
              color: '#fff',
            },
            headerTitleAlign: 'center',
            animation: 'slide_from_right',
            animationDuration: 350,
            gestureEnabled: true,
          }}
        />
        <Stack.Screen
          name="onboarding/create-wallet"
          options={{
            headerShown: false,
            animation: 'slide_from_right',
            animationDuration: 350,
            gestureEnabled: true,
          }}
        />
      </Stack.Protected>

      {/* Protected app screens - shown when app is initialized and either:
          1. User is authenticated, OR
          2. User has been authenticated at least once (subsequent modal auth), OR
          3. Biometrics are disabled, OR
          4. User needs biometric authentication (first time or re-auth) */}
      <Stack.Protected guard={shouldShowMainApp || shouldShowBiometricLogin}>
        <Stack.Screen
          name="BiometricLogin"
          options={{
            presentation: 'fullScreenModal',
            headerShown: false,
            gestureEnabled: false,
            animation: 'none',
          }}
        />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="Home" options={{ headerShown: false, title: 'Home', animation: 'fade' }} />
        <Stack.Screen name="Receive" />
        <Stack.Screen name="Settings" options={{ headerShown: false }} />
        <Stack.Screen
          name="onboarding/create-password"
          options={{
            headerShown: false,
            animation: 'slide_from_right',
            animationDuration: 350,
            gestureEnabled: true,
          }}
        />
        <Stack.Screen name="BackdoorNetworkSwitcher" options={{ headerShown: false }} />
        <Stack.Screen name="About" options={{ headerShown: false }} />
        <Stack.Screen name="YieldList" options={{ headerShown: false }} />
        <Stack.Screen name="Changelog" options={{ headerShown: false }} />
        <Stack.Screen name="SeedBackup" options={{ headerShown: false }} />
        <Stack.Screen
          name="SeedBackupQR"
          options={{
            presentation: 'formSheet',
            sheetAllowedDetents: [0.7],
            sheetGrabberVisible: true,
            headerShown: false,
            gestureEnabled: true,
            contentStyle: {
              height: '100%',
            },
          }}
        />
        <Stack.Screen name="Tools" options={{ headerShown: false }} />
        <Stack.Screen name="WalletConnectSessions" options={{ headerShown: false }} />
        <Stack.Screen
          name="WalletConnectApproveModal"
          options={{
            presentation: 'transparentModal',
            animation: 'fade',
            headerShown: false,
            gestureEnabled: true,
            contentStyle: {
              backgroundColor: 'transparent',
            },
          }}
        />
        <Stack.Screen name="SendAccountBased" options={{ headerShown: false }} />
        <Stack.Screen name="SendBtc" options={{ title: 'Send BTC' }} />
        <Stack.Screen name="SendEvm" options={{ title: 'Send' }} />
        <Stack.Screen
          name="FeeSelector"
          options={{
            presentation: 'formSheet',
            sheetAllowedDetents: [0.7],
            sheetGrabberVisible: true,
            headerTransparent: false,
            gestureEnabled: true,
            headerShown: false,
            contentStyle: {
              height: '100%',
              backgroundColor: 'rgba(0, 0, 0, 0.9)',
              borderWidth: 1,
              borderColor: 'rgba(255, 255, 255, 0.2)',
            },
          }}
        />
        <Stack.Screen name="send" options={{ headerShown: false }} />
        <Stack.Screen name="transfer" options={{ headerShown: false }} />
        <Stack.Screen name="issue-asset" options={{ headerShown: false }} />
        <Stack.Screen name="receive-rgb-token" options={{ headerShown: false }} />
        <Stack.Screen name="utxo-manager" options={{ headerShown: false }} />
        <Stack.Screen
          name="modals/transfer-select-asset"
          options={{
            presentation: 'transparentModal',
            animation: 'fade',
            headerShown: false,
            gestureEnabled: true,
            contentStyle: { backgroundColor: 'transparent' },
          }}
        />
        <Stack.Screen
          name="modals/transfer-confirm"
          options={{
            presentation: 'transparentModal',
            animation: 'fade',
            headerShown: false,
            gestureEnabled: true,
            contentStyle: { backgroundColor: 'transparent' },
          }}
        />
        <Stack.Screen
          name="modals/transfer-success"
          options={{
            presentation: 'transparentModal',
            animation: 'fade',
            headerShown: false,
            gestureEnabled: true,
            contentStyle: { backgroundColor: 'transparent' },
          }}
        />
        <Stack.Screen name="Onramp" options={{ headerShown: true }} />
        <Stack.Screen name="AskPassword" options={{ presentation: 'modal', headerShown: false }} />
        <Stack.Screen
          name="DAppBrowser"
          options={{
            headerShown: true,
            title: 'Browser',
            gestureEnabled: false,
            fullScreenGestureEnabled: false,
          }}
        />
        <Stack.Screen
          name="Action"
          options={{
            presentation: 'formSheet',
            sheetAllowedDetents: [0.95],
            sheetGrabberVisible: true,
            headerTransparent: false,
            gestureEnabled: true,
          }}
        />
        <Stack.Screen
          name="PocketSwitch"
          options={{
            presentation: 'transparentModal',
            animation: 'fade',
            headerShown: false,
            gestureEnabled: true,
            contentStyle: {
              backgroundColor: 'transparent',
            },
          }}
        />
        <Stack.Screen
          name="Transactions"
          options={{
            ...DefaultNavigatorOptions,
          }}
        />
        <Stack.Screen
          name="TransactionDetails"
          options={{
            presentation: 'transparentModal',
            animation: 'fade',
            headerShown: false,
            gestureEnabled: true,
            contentStyle: {
              backgroundColor: 'transparent',
            },
          }}
        />
        <Stack.Screen
          name="TransferDetails"
          options={{
            presentation: 'transparentModal',
            animation: 'fade',
            headerShown: false,
            gestureEnabled: true,
            contentStyle: {
              backgroundColor: 'transparent',
            },
          }}
        />
        <Stack.Screen
          name="ActionPopupModal"
          options={{
            presentation: 'transparentModal',
            animation: 'fade',
            headerShown: false,
            gestureEnabled: true,
            contentStyle: {
              backgroundColor: 'transparent',
            },
          }}
        />
        <Stack.Screen
          name="McpTunnelUrlModal"
          options={{
            presentation: 'transparentModal',
            animation: 'fade',
            headerShown: false,
            gestureEnabled: true,
            contentStyle: {
              backgroundColor: 'transparent',
            },
          }}
        />
        <Stack.Screen
          name="McpPermissionsModal"
          options={{
            presentation: 'transparentModal',
            animation: 'fade',
            headerShown: false,
            gestureEnabled: true,
            contentStyle: {
              backgroundColor: 'transparent',
            },
          }}
        />
        <Stack.Screen
          name="McpAgentActivateModal"
          options={{
            presentation: 'transparentModal',
            animation: 'fade',
            headerShown: false,
            gestureEnabled: true,
            contentStyle: {
              backgroundColor: 'transparent',
            },
          }}
        />
        <Stack.Screen
          name="ClaimUsernameModal"
          options={{
            presentation: 'formSheet',
            sheetAllowedDetents: 'fitToContents',
            sheetGrabberVisible: true,
            headerShown: false,
          }}
        />
      </Stack.Protected>

      <Stack.Screen
        name="ScanQr"
        options={{
          presentation: 'fullScreenModal',
          gestureEnabled: true,
          fullScreenGestureEnabled: true,
          animation: 'slide_from_bottom',
          headerShown: false,
        }}
      />

      <Stack.Screen name="+not-found" options={{ title: 'Not Found' }} />
    </Stack>
  );
}
