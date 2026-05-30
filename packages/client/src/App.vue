<template>
  <div class="app-container">
    <header class="header">
      <div class="header-left">
        <div class="logo">📝 协作文档</div>
        <div class="doc-title">{{ docId }}</div>
      </div>
      <div class="header-right">
        <div class="connection-status">
          <span class="status-dot" :class="status"></span>
          <span>{{ statusText }}</span>
        </div>
        <div class="user-info">
          <div class="user-avatar" :style="{ background: userColor }">
            {{ userName.charAt(0) }}
          </div>
          <span class="user-name">{{ userName }}</span>
        </div>
      </div>
    </header>

    <div class="main-content">
      <div class="editor-container">
        <div class="editor-wrapper">
          <div ref="editorContainer" class="editor">
            <div class="remote-cursors"></div>
          </div>
        </div>

        <div v-if="showConflict" class="conflict-indicator">
          ⚠️ 检测到编辑冲突，已自动合并
        </div>

        <div v-if="activeLocks.length > 0" class="lock-indicator">
          🔒 区域正在合并中，请稍候...
          <span v-for="lock in activeLocks" :key="lock.lockId" class="lock-detail">
            {{ lock.start }}-{{ lock.end }}
          </span>
        </div>
      </div>

      <aside class="sidebar">
        <div class="sidebar-title">
          👥 在线用户 ({{ onlineUsers.length }})
        </div>
        <div class="online-users">
          <div
            v-for="user in onlineUsers"
            :key="user.userId"
            class="user-item"
          >
            <div
              class="user-avatar"
              :style="{ background: user.color }"
            >
              {{ user.userName.charAt(0) }}
            </div>
            <span class="user-name">{{ user.userName }}</span>
            <span
              class="cursor-indicator"
              :style="{ background: user.color }"
            ></span>
          </div>
        </div>

        <div class="operation-log" v-if="operationLog.length > 0">
          <div class="operation-log-title">📋 最近操作</div>
          <div
            v-for="(log, index) in operationLog.slice(-10).reverse()"
            :key="index"
            class="operation-item"
          >
            <span class="operation-type" :class="log.type">{{ log.type }}</span>
            {{ log.preview }}
          </div>
        </div>

        <div class="version-info">
          <div>文档版本: v{{ version }}</div>
          <div>待同步操作: {{ pendingOps }}</div>
        </div>
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, nextTick } from 'vue';
import Quill from 'quill';
import 'quill/dist/quill.snow.css';
import { v4 as uuidv4 } from 'uuid';
import type { Range } from 'quill';
import type {
  Operation,
  CursorPosition,
  OnlineUser,
  SyncMessage,
  Op,
  TextLock
} from '@collab/shared';
import { detectConflict } from '@collab/shared';
import { CollaborationClient, type ConnectionStatus } from './collab/collabClient';
import { QuillCollaborationAdapter } from './collab/quillAdapter';

const WS_URL = 'ws://localhost:3001/ws';

const editorContainer = ref<HTMLElement | null>(null);
const status = ref<ConnectionStatus>('disconnected');
const version = ref(0);
const pendingOps = ref(0);
const showConflict = ref(false);
const activeLocks = ref<TextLock[]>([]);
const lockMessage = ref('');
const docId = ref('demo-doc');
const userId = ref(uuidv4());
const userName = ref(`用户${Math.floor(Math.random() * 10000)}`);
const userColor = ref('');
const onlineUsers = ref<OnlineUser[]>([]);
const operationLog = ref<Array<{ type: string; preview: string }>>([]);

let quill: Quill | null = null;
let adapter: QuillCollaborationAdapter | null = null;
let collabClient: CollaborationClient | null = null;
let conflictTimeout: number | null = null;

const statusText = computed(() => {
  const map: Record<ConnectionStatus, string> = {
    disconnected: '已断开',
    connecting: '连接中...',
    connected: '已连接',
    error: '连接错误'
  };
  return map[status.value];
});

function initQuill() {
  if (!editorContainer.value) return;

  quill = new Quill(editorContainer.value, {
    theme: 'snow',
    placeholder: '开始输入，体验多人实时协作...',
    modules: {
      toolbar: [
        [{ header: [1, 2, 3, false] }],
        ['bold', 'italic', 'underline', 'strike'],
        [{ list: 'ordered' }, { list: 'bullet' }],
        [{ color: [] }, { background: [] }],
        ['blockquote', 'code-block'],
        ['clean']
      ]
    }
  });

  adapter = new QuillCollaborationAdapter(quill);

  quill.on('text-change', (delta, oldDelta, source) => {
    if (!adapter || !collabClient) return;

    const result = adapter.handleTextChange(delta, oldDelta, source);
    if (result) {
      const operation = collabClient.sendOperation(result.ops, result.oldContent);
      
      result.ops.forEach(op => {
        const preview = op.type === 'insert' 
          ? `"${op.text.slice(0, 20)}${op.text.length > 20 ? '...' : ''}"`
          : op.type === 'delete' 
            ? `${op.length} 个字符` 
            : `${op.length} 个字符`;
        operationLog.value.push({
          type: op.type,
          preview: `位置 ${op.position}: ${preview}`
        });
      });

      pendingOps.value = collabClient.getPendingOperationCount();
    }
  });

  quill.on('selection-change', (range, oldRange, source) => {
    if (!adapter || !collabClient) return;

    const result = adapter.handleSelectionChange(range, oldRange, source);
    if (result) {
      collabClient.sendCursor(result.index, result.length);
    }
  });
}

function initCollaboration() {
  collabClient = new CollaborationClient({
    wsUrl: WS_URL,
    docId: docId.value,
    userId: userId.value,
    userName: userName.value
  });

  userColor.value = collabClient.getColor();

  collabClient.on('status', (newStatus) => {
    status.value = newStatus;
  });

  collabClient.on('sync', (data: SyncMessage['payload']) => {
    if (!adapter) return;
    
    adapter.setContent(data.content);
    version.value = data.version;
    onlineUsers.value = data.onlineUsers;
    
    if (data.cursors) {
      const container = editorContainer.value;
      if (container) {
        adapter.clearRemoteCursors(container);
        data.cursors.forEach(cursor => {
          if (cursor.userId !== userId.value) {
            adapter!.applyRemoteCursor(cursor);
          }
        });
      }
    }

    nextTick(() => {
      quill?.focus();
    });
  });

  collabClient.on('operation', (operation: Operation) => {
    if (!adapter || !collabClient) return;

    const pendingOpsList = collabClient.getPendingOperations();
    if (pendingOpsList.length > 0) {
      const allPendingOps = pendingOpsList.flatMap(op => op.ops);
      const hasConflict = detectConflict(operation.ops, allPendingOps);
      
      if (hasConflict) {
        showConflictIndicator();
      }

      const selection = quill?.getSelection();
      if (selection) {
        const transformedSelection = adapter.transformLocalSelection(selection, operation.ops);
        adapter.setIgnoreNextChange(true);
        adapter.applyRemoteOperation(operation);
        adapter.restoreSelection(transformedSelection);
        adapter.setIgnoreNextChange(false);
      } else {
        adapter.applyRemoteOperation(operation);
      }
    } else {
      const selection = quill?.getSelection();
      if (selection) {
        const transformedSelection = adapter.transformLocalSelection(selection, operation.ops);
        adapter.setIgnoreNextChange(true);
        adapter.applyRemoteOperation(operation);
        adapter.restoreSelection(transformedSelection);
        adapter.setIgnoreNextChange(false);
      } else {
        adapter.applyRemoteOperation(operation);
      }
    }

    version.value = collabClient.getVersion();

    operation.ops.forEach(op => {
      const preview = op.type === 'insert' 
        ? `"${op.text.slice(0, 20)}${op.text.length > 20 ? '...' : ''}"`
        : op.type === 'delete' 
          ? `${op.length} 个字符` 
          : `${op.length} 个字符`;
      operationLog.value.push({
        type: op.type,
        preview: `[远程] 位置 ${op.position}: ${preview}`
      });
    });

    const container = editorContainer.value;
    if (container) {
      for (const user of onlineUsers.value) {
        if (user.userId !== userId.value) {
          const cursor = {
            ...user,
            index: 0,
            length: 0
          };
          adapter.applyRemoteCursor(cursor);
        }
      }
    }
  });

  collabClient.on('cursor', (cursor: CursorPosition) => {
    if (!adapter) return;
    adapter.applyRemoteCursor(cursor);
    
    const existing = onlineUsers.value.find(u => u.userId === cursor.userId);
    if (!existing) {
      onlineUsers.value.push({
        userId: cursor.userId,
        userName: cursor.userName,
        color: cursor.color
      });
    }
  });

  collabClient.on('join', (user: OnlineUser) => {
    const existing = onlineUsers.value.find(u => u.userId === user.userId);
    if (!existing) {
      onlineUsers.value.push(user);
    }
  });

  collabClient.on('leave', (userId: string) => {
    onlineUsers.value = onlineUsers.value.filter(u => u.userId !== userId);
    const container = editorContainer.value;
    if (container && adapter) {
      adapter.removeRemoteCursor(userId, container);
    }
  });

  collabClient.on('ack', () => {
    if (collabClient) {
      pendingOps.value = collabClient.getPendingOperationCount();
    }
  });

  collabClient.on('lock', (lock: TextLock) => {
    if (!adapter) return;
    adapter.applyLock(lock);
    activeLocks.value = adapter.getLockedRegions();
    lockMessage.value = lock.reason;
  });

  collabClient.on('unlock', (payload) => {
    if (!adapter) return;
    adapter.removeLock(payload.lockId);
    activeLocks.value = adapter.getLockedRegions();
    if (activeLocks.value.length === 0) {
      lockMessage.value = '';
    }
  });

  collabClient.on('error', (error) => {
    console.error('Collaboration error:', error);
  });

  collabClient.connect().catch(err => {
    console.error('Failed to connect:', err);
  });
}

function showConflictIndicator() {
  showConflict.value = true;
  
  if (conflictTimeout) {
    clearTimeout(conflictTimeout);
  }
  
  conflictTimeout = window.setTimeout(() => {
    showConflict.value = false;
  }, 3000);
}

onMounted(() => {
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('docId')) {
    docId.value = urlParams.get('docId')!;
  }
  if (urlParams.get('userName')) {
    userName.value = urlParams.get('userName')!;
  }
  if (urlParams.get('userId')) {
    userId.value = urlParams.get('userId')!;
  }

  initQuill();
  initCollaboration();
});

onUnmounted(() => {
  if (collabClient) {
    collabClient.disconnect();
  }
  if (conflictTimeout) {
    clearTimeout(conflictTimeout);
  }
});
</script>
