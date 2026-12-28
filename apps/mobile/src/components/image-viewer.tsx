import { useRef, useState } from 'react';
import {
  Alert,
  type GestureResponderEvent,
  Image,
  type ImageStyle,
  Platform,
  Pressable,
  type StyleProp,
  StyleSheet,
  View,
} from 'react-native';
import { t } from '../i18n';
import { zoomPhoto } from '../lib/photo-size';
import { Reader, ReaderButton } from './reader';

export function ViewableImage({
  uri,
  label,
  style,
  onError,
  contain = false,
}: {
  uri: string;
  label: string;
  style: StyleProp<ImageStyle>;
  onError: () => void;
  contain?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={label}
        onPress={() => setOpen(true)}
        style={contain && { flex: 1 }}
      >
        <Image
          source={{ uri }}
          style={style}
          resizeMode={contain ? 'contain' : 'cover'}
          onError={onError}
        />
      </Pressable>
      {open && <ImageViewer uri={uri} title={label} close={() => setOpen(false)} />}
    </>
  );
}

const initial = { x: 0, y: 0, scale: 1 };
function ImageViewer({ uri, title, close }: { uri: string; title: string; close: () => void }) {
  const [saved, setSaved] = useState(false);
  const saving = useRef(false);
  const save = async () => {
    if (saving.current || saved) return;
    saving.current = true;
    try {
      if (Platform.OS === 'ios') {
        // 只添加到相册，不读回 PHAsset。
        const media = await import('expo-media-library/legacy');
        await media.saveToLibraryAsync(uri);
      } else {
        const media = await import('expo-media-library');
        if (
          Platform.OS === 'android' &&
          Platform.Version < 30 &&
          !(await media.requestPermissionsAsync(true)).granted
        )
          throw Error('permission');
        await media.Asset.create(uri);
      }
      setSaved(true);
    } catch {
      Alert.alert(t('reading.saveFailed'));
    } finally {
      saving.current = false;
    }
  };
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [aspect, setAspect] = useState(1);
  const transform = useRef(initial);
  const [view, setView] = useState(initial);
  const previous = useRef<{ x: number; y: number; distance: number }>(undefined);
  const reset = () => {
    previous.current = undefined;
    transform.current = initial;
    setView(initial);
  };
  const move = (event: GestureResponderEvent) => {
    const [a, b] = event.nativeEvent.touches;
    if (!a) return;
    const x = (a.locationX + (b?.locationX ?? a.locationX) - box.width) / 2;
    const y = (a.locationY + (b?.locationY ?? a.locationY) - box.height) / 2;
    const distance = b ? Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) : 0;
    const last = previous.current;
    previous.current = { x, y, distance };
    if (!last) return;
    transform.current = zoomPhoto(transform.current, last, previous.current, box, aspect);
    setView(transform.current);
  };
  return (
    <Reader
      title={title}
      close={close}
      actions={
        <ReaderButton
          icon={
            saved
              ? { ios: 'checkmark', android: 'check' }
              : { ios: 'square.and.arrow.down', android: 'download' }
          }
          label={t(saved ? 'reading.saved' : 'reading.save')}
          onPress={() => void save()}
        />
      }
    >
      <View
        style={{ flex: 1, overflow: 'hidden' }}
        onLayout={(e) => {
          setBox(e.nativeEvent.layout);
          reset();
        }}
        onStartShouldSetResponder={() => true}
        onResponderGrant={move}
        onResponderMove={move}
        onResponderRelease={() => {
          previous.current = undefined;
        }}
        onResponderTerminate={() => {
          previous.current = undefined;
        }}
      >
        <Image
          pointerEvents="none"
          source={{ uri }}
          resizeMode="contain"
          onLoad={(e) => {
            const { width, height } = e.nativeEvent.source;
            if (height) setAspect(width / height);
          }}
          style={[
            StyleSheet.absoluteFill,
            { transform: [{ translateX: view.x }, { translateY: view.y }, { scale: view.scale }] },
          ]}
        />
      </View>
    </Reader>
  );
}
