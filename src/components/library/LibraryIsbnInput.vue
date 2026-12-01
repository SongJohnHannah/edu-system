<template>
  <div class="library-input-group">
    <label class="library-field" :for="inputId">ISBN</label>
    <div class="library-inline">
      <input :id="inputId" :value="modelValue" class="library-input" inputmode="text" autocomplete="off" maxlength="40"
        placeholder="输入书背条码下的号码" :disabled="locked" @input="emit('update:modelValue', $event.target.value)" @keydown.enter.prevent="submit(modelValue)" />
      <button type="button" class="library-button" :disabled="locked || !modelValue.trim()" @click="submit(modelValue)">查找 ISBN</button>
    </div>
    <div class="library-inline">
      <LibraryCamera :label="scanning ? '正在识别…' : '拍条码'" :disabled="locked" primary barcode @photo="scanPhoto" />
      <button type="button" class="library-button" :disabled="locked" @click="gallery.click()">选择条码照片</button>
      <input ref="gallery" type="file" accept="image/*" hidden @change="scan" />
    </div>
    <p v-if="message" class="library-error" role="alert">{{ message }}</p>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { normalizeIsbn } from '../../../shared/isbn.js'
import { readPhoto } from './coverPhoto.js'
import LibraryCamera from './LibraryCamera.vue'

const props = defineProps({ modelValue: { type: String, default: '' }, disabled: Boolean, inputId: { type: String, required: true } })
const emit = defineEmits(['update:modelValue', 'isbn'])
const gallery = ref(null)
const scanning = ref(false)
const message = ref('')
const locked = computed(() => props.disabled || scanning.value)

function submit(value) {
  if (props.disabled) return
  const isbn = normalizeIsbn(value)
  message.value = isbn ? '' : '请检查 ISBN 号码，或重新拍摄书背条码'
  if (isbn) {
    emit('update:modelValue', isbn)
    emit('isbn', isbn)
  }
}

function scan(event) {
  const file = event.target.files[0]
  event.target.value = ''
  return scanPhoto(file)
}

async function scanPhoto(file) {
  if (!file || locked.value) return
  scanning.value = true
  message.value = ''
  try {
    const { BarcodeFormat, BrowserMultiFormatReader, DecodeHintType } = await import('@zxing/library')
    const hints = new Map([[DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13]], [DecodeHintType.TRY_HARDER, true]])
    const reader = new BrowserMultiFormatReader(hints)
    try { submit((await reader.decodeFromImageUrl(await readPhoto(file))).getText()) }
    finally { reader.reset() }
  } catch { message.value = '未识别到 ISBN 条码，请靠近拍清楚，或输入条码下的号码' }
  finally { scanning.value = false }
}
</script>
