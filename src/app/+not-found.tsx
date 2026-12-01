import { Stack, useRouter } from 'expo-router';
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { BRAND } from '@/constants/brand';

// Plain 404 for unknown routes and unknown prismplus:// deep links. No route listing, even in dev.
export default function NotFoundScreen() {
  const router = useRouter();
  return (
    <SafeAreaView style={styles.safe}>
      <Stack.Screen options={{ title: 'Page not found', headerShown: false }} />
      <View style={styles.container}>
        <Text style={styles.title} accessibilityRole="header">
          Page not found
        </Text>
        <Text style={styles.body}>This screen doesn't exist or is no longer available.</Text>
        <TouchableOpacity
          testID="not-found-go-to-jobs"
          accessibilityRole="button"
          style={styles.button}
          onPress={() => router.replace('/(tabs)')}
        >
          <Text style={styles.buttonText}>Go to Jobs</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#FFFFFF' },
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  title: { fontSize: 22, fontWeight: '700', color: BRAND.header, marginBottom: 8 },
  body: { fontSize: 15, color: '#4B5563', textAlign: 'center', marginBottom: 24 },
  button: { backgroundColor: BRAND.accent, paddingVertical: 12, paddingHorizontal: 24, borderRadius: 8 },
  buttonText: { color: BRAND.onBackground, fontSize: 16, fontWeight: '600' },
});
