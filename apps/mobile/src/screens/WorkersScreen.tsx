import Feather from '@expo/vector-icons/Feather';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { ApiError, Worker, WorkerProductionResult } from '@factory-cloud-datasnyc/shared';
import {
  validateWorkerName,
  validateWorkerPhone,
  WORKER_PHONE_MAX_LENGTH,
} from '@factory-cloud-datasnyc/shared';
import { apiClient } from '../api/client';
import { Banner, type BannerAction } from '../components/Banner';
import { EmptyState } from '../components/EmptyState';
import { ExcelExportCard } from '../components/ExcelExportCard';
import { LoadingBlock } from '../components/LoadingBlock';
import { ModalSheet } from '../components/ModalSheet';
import { MovementCard } from '../components/MovementCard';
import { ScreenHeader } from '../components/ScreenHeader';
import { describeError, toApiError } from '../lib/apiError';
import { formatQuantity } from '../lib/format';
import { colors, numberText, radius } from '../theme';

type RangeKey = 'month' | 'last30' | 'all';

const RANGE_OPTIONS: Array<{ key: RangeKey; label: string }> = [
  { key: 'month', label: '本月' },
  { key: 'last30', label: '近30天' },
  { key: 'all', label: '全部' },
];

function formatDay(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 本月 = 当月 1 日至今天；近30天 = 含今天的最近 30 天；全部不传日期 */
export function productionRange(range: RangeKey, today = new Date()): { from?: string; to?: string } {
  if (range === 'all') {
    return {};
  }
  if (range === 'month') {
    return {
      from: formatDay(new Date(today.getFullYear(), today.getMonth(), 1)),
      to: formatDay(today),
    };
  }
  return {
    from: formatDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 29)),
    to: formatDay(today),
  };
}

export interface WorkersScreenProps {
  onSessionExpired: () => void;
}

function Separator() {
  return <View style={styles.separator} />;
}

export function WorkersScreen({ onSessionExpired }: WorkersScreenProps) {
  const [keywordDraft, setKeywordDraft] = useState('');
  const [keyword, setKeyword] = useState('');
  const [searchTick, setSearchTick] = useState(0);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listRefreshing, setListRefreshing] = useState(false);
  const [listError, setListError] = useState<ApiError | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const listTicketRef = useRef(0);

  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createPhone, setCreatePhone] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [renameTarget, setRenameTarget] = useState<Worker | null>(null);
  const [renameName, setRenameName] = useState('');
  const [renamePhone, setRenamePhone] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);

  const [deactivateTarget, setDeactivateTarget] = useState<Worker | null>(null);
  const [mutating, setMutating] = useState(false);

  const [selectedWorker, setSelectedWorker] = useState<Worker | null>(null);
  const [range, setRange] = useState<RangeKey>('month');
  const [production, setProduction] = useState<WorkerProductionResult | null>(null);
  const [productionLoading, setProductionLoading] = useState(false);
  const [productionError, setProductionError] = useState<ApiError | null>(null);
  const productionTicketRef = useRef(0);

  const loadWorkers = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      const ticket = ++listTicketRef.current;
      if (mode === 'refresh') {
        setListRefreshing(true);
      } else {
        setListLoading(true);
      }
      try {
        const items = await apiClient.listWorkers({
          keyword: keyword.length > 0 ? keyword : undefined,
          includeInactive,
        });
        if (ticket !== listTicketRef.current) {
          return;
        }
        setWorkers(items);
        setListError(null);
        setLastUpdatedAt(new Date());
      } catch (caught) {
        if (ticket !== listTicketRef.current) {
          return;
        }
        setListError(toApiError(caught));
      } finally {
        if (ticket === listTicketRef.current) {
          setListLoading(false);
          setListRefreshing(false);
        }
      }
    },
    [keyword, includeInactive, searchTick],
  );

  useEffect(() => {
    void loadWorkers('initial');
    return () => {
      listTicketRef.current += 1;
    };
  }, [loadWorkers]);

  const loadProduction = useCallback(async () => {
    if (!selectedWorker) {
      return;
    }
    const ticket = ++productionTicketRef.current;
    setProductionLoading(true);
    setProductionError(null);
    try {
      const dates = productionRange(range);
      const result = await apiClient.getWorkerProduction(selectedWorker.id, {
        from: dates.from,
        to: dates.to,
      });
      if (ticket !== productionTicketRef.current) {
        return;
      }
      setProduction(result);
    } catch (caught) {
      if (ticket !== productionTicketRef.current) {
        return;
      }
      setProductionError(toApiError(caught));
    } finally {
      if (ticket === productionTicketRef.current) {
        setProductionLoading(false);
      }
    }
  }, [selectedWorker, range]);

  useEffect(() => {
    if (!selectedWorker) {
      productionTicketRef.current += 1;
      setProduction(null);
      setProductionError(null);
      return;
    }
    void loadProduction();
    return () => {
      productionTicketRef.current += 1;
    };
  }, [selectedWorker, loadProduction]);

  const listNotice = listError ? describeError(listError) : null;
  const listActions: BannerAction[] = [];
  if (listNotice?.action === 'relogin') {
    listActions.push({ label: '重新登录', primary: true, onPress: onSessionExpired });
  } else if (listNotice?.action === 'retry') {
    listActions.push({ label: '重试', primary: true, onPress: () => void loadWorkers('initial') });
  }

  const productionNotice = productionError ? describeError(productionError) : null;
  const productionActions: BannerAction[] = [];
  if (productionNotice?.action === 'relogin') {
    productionActions.push({ label: '重新登录', primary: true, onPress: onSessionExpired });
  } else if (productionNotice?.action === 'retry') {
    productionActions.push({ label: '重试', primary: true, onPress: () => void loadProduction() });
  }

  const submitSearch = () => {
    const next = keywordDraft.trim();
    if (next === keyword) {
      setSearchTick((tick) => tick + 1);
    } else {
      setKeyword(next);
    }
  };

  const openCreate = () => {
    setCreateName('');
    setCreatePhone('');
    setCreateError(null);
    setCreateOpen(true);
  };

  const submitCreate = async () => {
    if (creating) {
      return;
    }
    const issue = validateWorkerName(createName);
    if (issue) {
      setCreateError(issue);
      return;
    }
    const trimmedPhone = createPhone.trim();
    const phoneIssue = trimmedPhone.length > 0 ? validateWorkerPhone(trimmedPhone) : null;
    if (phoneIssue) {
      setCreateError(phoneIssue);
      return;
    }
    setCreating(true);
    setCreateError(null);
    setActionError(null);
    try {
      await apiClient.createWorker({
        name: createName.trim(),
        phone: trimmedPhone.length > 0 ? trimmedPhone : null,
      });
      setCreateOpen(false);
      await loadWorkers('refresh');
    } catch (caught) {
      setCreateError(toApiError(caught).message);
    } finally {
      setCreating(false);
    }
  };

  const openRename = (worker: Worker) => {
    setRenameTarget(worker);
    setRenameName(worker.name);
    setRenamePhone(worker.phone ?? '');
    setRenameError(null);
  };

  const submitRename = async () => {
    if (renaming || !renameTarget) {
      return;
    }
    const issue = validateWorkerName(renameName);
    if (issue) {
      setRenameError(issue);
      return;
    }
    const trimmedPhone = renamePhone.trim();
    const phoneIssue = trimmedPhone.length > 0 ? validateWorkerPhone(trimmedPhone) : null;
    if (phoneIssue) {
      setRenameError(phoneIssue);
      return;
    }
    setRenaming(true);
    setRenameError(null);
    setActionError(null);
    try {
      await apiClient.updateWorker(renameTarget.id, {
        name: renameName.trim(),
        phone: trimmedPhone.length > 0 ? trimmedPhone : null,
      });
      setRenameTarget(null);
      await loadWorkers('refresh');
    } catch (caught) {
      setRenameError(toApiError(caught).message);
    } finally {
      setRenaming(false);
    }
  };

  const confirmDeactivate = async () => {
    if (mutating || !deactivateTarget) {
      return;
    }
    setMutating(true);
    setActionError(null);
    try {
      await apiClient.deleteWorker(deactivateTarget.id);
      setDeactivateTarget(null);
      await loadWorkers('refresh');
    } catch (caught) {
      setDeactivateTarget(null);
      setActionError(toApiError(caught).message);
    } finally {
      setMutating(false);
    }
  };

  const restoreWorker = async (worker: Worker) => {
    if (mutating) {
      return;
    }
    setMutating(true);
    setActionError(null);
    try {
      await apiClient.updateWorker(worker.id, { active: true });
      await loadWorkers('refresh');
    } catch (caught) {
      setActionError(toApiError(caught).message);
    } finally {
      setMutating(false);
    }
  };

  const openProduction = (worker: Worker) => {
    setSelectedWorker(worker);
    setRange('month');
  };

  if (selectedWorker) {
    const workerName = production?.worker.name ?? selectedWorker.name;
    const workerPhone = production?.worker.phone ?? selectedWorker.phone;
    return (
      <View style={styles.screen}>
        <View style={styles.detailHeader}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回职工列表"
            testID="worker-detail-back"
            onPress={() => setSelectedWorker(null)}
            style={styles.backButton}
          >
            <Feather name="arrow-left" size={15} color={colors.ink2} />
            <Text style={styles.backText}>返回</Text>
          </Pressable>
          <Text style={styles.detailTitle}>入库产量统计</Text>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>算工资</Text>
          </View>
        </View>
        <ScrollView style={styles.scroll} contentContainerStyle={styles.detailContent}>
          <View style={styles.hero}>
            <View style={styles.heroTop}>
              <Feather name="user" size={16} color={colors.brand} />
              <Text style={styles.heroName} testID="production-worker-name">
                {workerName}
              </Text>
            </View>
            {workerPhone ? (
              <Text style={styles.workerMeta} testID="production-worker-phone">
                电话：{workerPhone}
              </Text>
            ) : null}
            <Text style={styles.heroHint}>入库产量统计（不含出库），按成品规格汇总，可直接用于计算工资。</Text>
          </View>

          <View style={styles.filterGroup}>
            <Text style={styles.filterLabel}>日期范围</Text>
            <View style={styles.segment}>
              {RANGE_OPTIONS.map((option) => {
                const active = option.key === range;
                return (
                  <Pressable
                    key={option.key}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    testID={`production-range-${option.key}`}
                    onPress={() => setRange(option.key)}
                    style={[styles.segmentButton, active ? styles.segmentButtonActive : null]}
                  >
                    <Text style={[styles.segmentText, active ? styles.segmentTextActive : null]}>
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {productionNotice ? (
            <Banner
              tone="danger"
              title={productionNotice.title}
              message={productionNotice.message}
              actions={productionActions}
            />
          ) : null}

          <View style={styles.sectionHead}>
            <Text style={styles.sectionTitle}>规格产量汇总</Text>
            {production ? <Text style={styles.sectionMeta}>共 {production.items.length} 种规格</Text> : null}
          </View>
          {productionLoading ? (
            <LoadingBlock />
          ) : production && production.items.length > 0 ? (
            production.items.map((item) => (
              <View key={item.materialId} style={styles.productionCard} testID="production-item">
                <View style={styles.productionTop}>
                  <Text style={styles.productionName} numberOfLines={1}>
                    {item.materialName}
                  </Text>
                  <Text style={styles.productionCount}>{item.recordCount} 笔</Text>
                </View>
                <View style={styles.productionGrid}>
                  <View style={styles.productionCell}>
                    <Text style={styles.productionLabel}>入库数量</Text>
                    <Text style={styles.productionValue}>{formatQuantity(item.inQty)} 件</Text>
                  </View>
                  <View style={styles.productionCell}>
                    <Text style={styles.productionLabel}>入库重量</Text>
                    <Text style={styles.productionValue}>{item.inWeight} 吨</Text>
                  </View>
                </View>
              </View>
            ))
          ) : production ? (
            <EmptyState title="该范围内暂无产量记录" description="试试切换日期范围。" />
          ) : null}

          {production && !productionLoading ? (
            <>
              <View style={styles.sectionHead}>
                <Text style={styles.sectionTitle}>入库明细</Text>
                <Text style={styles.sectionMeta}>共 {production.movements.length} 条</Text>
              </View>
              {production.movements.length > 0 ? (
                <View style={styles.movements}>
                  {production.movements.map((movement) => (
                    <MovementCard key={movement.id} item={movement} />
                  ))}
                </View>
              ) : (
                <Text style={styles.emptyHint}>该范围内没有入库明细。</Text>
              )}
            </>
          ) : null}
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader
        title="职工"
        subtitle="浏览在厂/离厂职工 · 维护职工与产量"
        badge="管理"
        lastUpdatedAt={lastUpdatedAt}
        refreshing={listLoading || listRefreshing}
        error={listError !== null}
      />
      <FlatList
        data={workers}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <View style={styles.workerCard} testID={`worker-card-${item.id}`}>
            <View style={styles.workerTop}>
              <View style={styles.workerNameRow}>
                <Feather name="user" size={13} color={colors.ink3} />
                <Text style={styles.workerName} numberOfLines={1}>
                  {item.name}
                </Text>
              </View>
              <View
                style={[
                  styles.statusBadge,
                  { backgroundColor: item.active ? colors.inTint : colors.surface2 },
                ]}
              >
                <Text style={[styles.statusText, { color: item.active ? colors.in : colors.ink3 }]}>
                  {item.active ? '在厂' : '已离厂'}
                </Text>
              </View>
            </View>
            {item.phone ? (
              <Text style={styles.workerMeta} testID={`worker-phone-${item.id}`}>
                电话：{item.phone}
              </Text>
            ) : null}
            {item.deactivatedAt ? (
              <Text style={styles.workerMeta}>离厂时间 {item.deactivatedAt.slice(0, 10)}</Text>
            ) : null}
            <View style={styles.workerActions}>
              <Pressable
                accessibilityRole="button"
                testID={`worker-production-${item.id}`}
                onPress={() => openProduction(item)}
                style={styles.actionButton}
              >
                <Text style={styles.actionText}>查看产量</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                testID={`worker-rename-${item.id}`}
                onPress={() => openRename(item)}
                style={styles.actionButton}
              >
                <Text style={styles.actionText}>编辑</Text>
              </Pressable>
              {item.active ? (
                <Pressable
                  accessibilityRole="button"
                  testID={`worker-deactivate-${item.id}`}
                  onPress={() => {
                    setActionError(null);
                    setDeactivateTarget(item);
                  }}
                  style={[styles.actionButton, styles.actionDanger]}
                >
                  <Text style={[styles.actionText, styles.actionDangerText]}>离厂</Text>
                </Pressable>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  testID={`worker-restore-${item.id}`}
                  disabled={mutating}
                  onPress={() => {
                    void restoreWorker(item);
                  }}
                  style={styles.actionButton}
                >
                  <Text style={styles.actionText}>恢复</Text>
                </Pressable>
              )}
            </View>
          </View>
        )}
        ItemSeparatorComponent={Separator}
        ListHeaderComponent={
          <View style={styles.headerBlock}>
            {listNotice ? (
              <Banner tone="danger" title={listNotice.title} message={listNotice.message} actions={listActions} />
            ) : null}
            {actionError ? (
              <Banner tone="danger" title="操作失败" message={actionError} />
            ) : null}
            <View style={styles.searchRow}>
              <View style={styles.searchWrap}>
                <Feather name="search" size={15} color={colors.ink4} style={styles.searchIcon} />
                <TextInput
                  value={keywordDraft}
                  onChangeText={setKeywordDraft}
                  onSubmitEditing={submitSearch}
                  placeholder="搜索职工姓名或电话"
                  placeholderTextColor={colors.ink4}
                  returnKeyType="search"
                  autoCapitalize="none"
                  autoCorrect={false}
                  accessibilityLabel="搜索职工姓名或电话"
                  testID="worker-search-input"
                  style={styles.searchInput}
                />
              </View>
              <Pressable accessibilityRole="button" onPress={submitSearch} style={styles.queryButton}>
                <Text style={styles.queryText}>查询</Text>
              </Pressable>
            </View>
            <View style={styles.toolsRow}>
              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: includeInactive }}
                testID="worker-include-inactive"
                onPress={() => setIncludeInactive((value) => !value)}
                style={styles.toggle}
              >
                <Feather
                  name={includeInactive ? 'check-square' : 'square'}
                  size={14}
                  color={includeInactive ? colors.brand : colors.ink3}
                />
                <Text style={styles.toggleText}>包含已离厂</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                testID="worker-add-button"
                onPress={openCreate}
                style={styles.addButton}
              >
                <Feather name="plus" size={14} color={colors.surface} />
                <Text style={styles.addText}>新增职工</Text>
              </Pressable>
            </View>
            <ExcelExportCard mode="workers" onSessionExpired={onSessionExpired} />
          </View>
        }
        ListEmptyComponent={
          listLoading ? (
            <LoadingBlock />
          ) : (
            <EmptyState
              title={listError ? '加载失败' : keyword.length > 0 ? '没有匹配的职工' : '暂无职工'}
              description={
                listError
                  ? '请点击上方「重试」或下拉刷新。'
                  : keyword.length > 0
                    ? '试试更换姓名关键字，或打开「包含已离厂」。'
                    : '点击右上角「新增职工」录入第一位职工。'
              }
            />
          )
        }
        contentContainerStyle={[styles.content, workers.length === 0 ? styles.contentEmpty : null]}
        refreshControl={
          <RefreshControl
            refreshing={listRefreshing}
            onRefresh={() => void loadWorkers('refresh')}
            tintColor={colors.brand}
            colors={[colors.brand]}
          />
        }
      />

      <ModalSheet
        visible={createOpen}
        title="新增职工"
        testID="worker-create-modal"
        onClose={() => {
          if (!creating) {
            setCreateOpen(false);
          }
        }}
      >
        <Text style={styles.modalHint}>职工允许重名；姓名会显示在流水卡片上。</Text>
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>职工姓名</Text>
          <TextInput
            value={createName}
            onChangeText={setCreateName}
            placeholder="请输入职工姓名"
            placeholderTextColor={colors.ink4}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="职工姓名"
            style={styles.input}
            editable={!creating}
          />
        </View>
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>电话号码（选填）</Text>
          <TextInput
            value={createPhone}
            onChangeText={setCreatePhone}
            placeholder={`选填，最多 ${WORKER_PHONE_MAX_LENGTH} 字`}
            placeholderTextColor={colors.ink4}
            keyboardType="phone-pad"
            maxLength={WORKER_PHONE_MAX_LENGTH}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="电话号码"
            style={styles.input}
            editable={!creating}
          />
        </View>
        {createError ? <Text style={styles.formError}>{createError}</Text> : null}
        <View style={styles.modalActions}>
          <Pressable
            accessibilityRole="button"
            disabled={creating}
            onPress={() => setCreateOpen(false)}
            style={styles.modalButton}
          >
            <Text style={styles.modalButtonText}>取消</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={creating}
            onPress={() => void submitCreate()}
            style={[styles.modalButton, styles.modalButtonPrimary, creating ? styles.disabled : null]}
          >
            <Text style={styles.modalButtonPrimaryText}>{creating ? '保存中…' : '保存'}</Text>
          </Pressable>
        </View>
      </ModalSheet>

      <ModalSheet
        visible={renameTarget !== null}
        title="编辑职工"
        testID="worker-rename-modal"
        onClose={() => {
          if (!renaming) {
            setRenameTarget(null);
          }
        }}
      >
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>职工姓名</Text>
          <TextInput
            value={renameName}
            onChangeText={setRenameName}
            placeholder="请输入职工姓名"
            placeholderTextColor={colors.ink4}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="新姓名"
            style={styles.input}
            editable={!renaming}
          />
        </View>
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>电话号码（选填）</Text>
          <TextInput
            value={renamePhone}
            onChangeText={setRenamePhone}
            placeholder={`选填，最多 ${WORKER_PHONE_MAX_LENGTH} 字`}
            placeholderTextColor={colors.ink4}
            keyboardType="phone-pad"
            maxLength={WORKER_PHONE_MAX_LENGTH}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="电话号码"
            style={styles.input}
            editable={!renaming}
          />
        </View>
        {renameError ? <Text style={styles.formError}>{renameError}</Text> : null}
        <View style={styles.modalActions}>
          <Pressable
            accessibilityRole="button"
            disabled={renaming}
            onPress={() => setRenameTarget(null)}
            style={styles.modalButton}
          >
            <Text style={styles.modalButtonText}>取消</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={renaming}
            onPress={() => void submitRename()}
            style={[styles.modalButton, styles.modalButtonPrimary, renaming ? styles.disabled : null]}
          >
            <Text style={styles.modalButtonPrimaryText}>{renaming ? '保存中…' : '保存'}</Text>
          </Pressable>
        </View>
      </ModalSheet>

      <ModalSheet
        visible={deactivateTarget !== null}
        title="确认离厂"
        testID="worker-deactivate-modal"
        onClose={() => {
          if (!mutating) {
            setDeactivateTarget(null);
          }
        }}
      >
        <Text style={styles.modalBody}>
          {deactivateTarget ? `${deactivateTarget.name} 将标记为已离厂。` : ''}
        </Text>
        <Text style={styles.modalHint}>离厂不会删除历史流水，仅从在厂列表移除，之后可随时恢复。</Text>
        <View style={styles.modalActions}>
          <Pressable
            accessibilityRole="button"
            disabled={mutating}
            onPress={() => setDeactivateTarget(null)}
            style={styles.modalButton}
          >
            <Text style={styles.modalButtonText}>取消</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            testID="worker-confirm-deactivate"
            disabled={mutating}
            onPress={() => void confirmDeactivate()}
            style={[styles.modalButton, styles.modalButtonDanger, mutating ? styles.disabled : null]}
          >
            <Text style={styles.modalButtonPrimaryText}>{mutating ? '处理中…' : '确认离厂'}</Text>
          </Pressable>
        </View>
      </ModalSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  scroll: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 22,
  },
  contentEmpty: {
    flexGrow: 1,
  },
  headerBlock: {
    gap: 10,
    marginBottom: 12,
  },
  searchRow: {
    flexDirection: 'row',
    gap: 8,
  },
  searchWrap: {
    flex: 1,
    position: 'relative',
    justifyContent: 'center',
  },
  searchIcon: {
    position: 'absolute',
    left: 9,
    zIndex: 1,
  },
  searchInput: {
    height: 36,
    paddingLeft: 30,
    paddingRight: 10,
    paddingVertical: 0,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    color: colors.ink,
    fontSize: 13.5,
    textAlignVertical: 'center',
  },
  queryButton: {
    height: 36,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  queryText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.ink,
  },
  toolsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 34,
  },
  toggleText: {
    fontSize: 12.5,
    color: colors.ink2,
  },
  addButton: {
    marginLeft: 'auto',
    height: 34,
    paddingHorizontal: 12,
    borderRadius: radius.sm,
    backgroundColor: colors.brand,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  addText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.surface,
  },
  separator: {
    height: 10,
  },
  workerCard: {
    paddingVertical: 11,
    paddingHorizontal: 13,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  workerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  workerNameRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  workerName: {
    flexShrink: 1,
    fontSize: 14.5,
    fontWeight: '600',
    color: colors.ink,
  },
  statusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
  },
  statusText: {
    fontSize: 11,
    fontWeight: '600',
  },
  workerMeta: {
    marginTop: 4,
    fontSize: 11,
    color: colors.ink3,
  },
  workerActions: {
    flexDirection: 'row',
    gap: 7,
    marginTop: 9,
  },
  actionButton: {
    flex: 1,
    height: 32,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionDanger: {
    borderColor: colors.danger,
    backgroundColor: colors.dangerTint,
  },
  actionText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.ink,
  },
  actionDangerText: {
    color: colors.danger,
  },
  detailHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingTop: 4,
    paddingHorizontal: 14,
    paddingBottom: 9,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  backButton: {
    height: 32,
    paddingHorizontal: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  backText: {
    fontSize: 12.5,
    color: colors.ink2,
  },
  detailTitle: {
    fontSize: 17,
    fontWeight: '600',
    color: colors.ink,
  },
  badge: {
    marginLeft: 'auto',
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: 3,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  badgeText: {
    fontSize: 10,
    color: colors.ink3,
  },
  detailContent: {
    gap: 11,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 26,
  },
  hero: {
    gap: 4,
    paddingVertical: 12,
    paddingHorizontal: 13,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  heroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  heroName: {
    flexShrink: 1,
    fontSize: 17,
    fontWeight: '600',
    color: colors.ink,
  },
  heroHint: {
    fontSize: 11.5,
    lineHeight: 18,
    color: colors.ink3,
  },
  filterGroup: {
    gap: 5,
  },
  filterLabel: {
    fontSize: 11.5,
    fontWeight: '500',
    color: colors.ink2,
  },
  segment: {
    flexDirection: 'row',
    gap: 3,
    padding: 3,
    borderRadius: 8,
    backgroundColor: colors.surface3,
  },
  segmentButton: {
    flex: 1,
    height: 30,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentButtonActive: {
    backgroundColor: colors.surface,
    elevation: 1,
  },
  segmentText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.ink2,
  },
  segmentTextActive: {
    color: colors.ink,
    fontWeight: '600',
  },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
    marginTop: 3,
  },
  sectionTitle: {
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.ink,
  },
  sectionMeta: {
    marginLeft: 'auto',
    fontSize: 11,
    color: colors.ink3,
    ...numberText,
  },
  productionCard: {
    gap: 8,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  productionTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  productionName: {
    flexShrink: 1,
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.ink,
  },
  productionCount: {
    marginLeft: 'auto',
    fontSize: 11,
    color: colors.ink3,
    ...numberText,
  },
  productionGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    borderStyle: 'dashed',
  },
  productionCell: {
    width: '47%',
  },
  productionLabel: {
    fontSize: 10.5,
    color: colors.ink3,
  },
  productionValue: {
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.ink,
    ...numberText,
  },
  movements: {
    gap: 10,
  },
  emptyHint: {
    fontSize: 12,
    color: colors.ink3,
  },
  modalHint: {
    fontSize: 11.5,
    lineHeight: 18,
    color: colors.ink3,
  },
  modalBody: {
    fontSize: 13,
    color: colors.ink2,
  },
  field: {
    gap: 5,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.ink2,
  },
  input: {
    height: 40,
    paddingHorizontal: 11,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    color: colors.ink,
    fontSize: 13.5,
    textAlignVertical: 'center',
  },
  formError: {
    fontSize: 12,
    color: colors.danger,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 2,
  },
  modalButton: {
    height: 34,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalButtonPrimary: {
    borderColor: colors.brand,
    backgroundColor: colors.brand,
  },
  modalButtonDanger: {
    borderColor: colors.danger,
    backgroundColor: colors.danger,
  },
  modalButtonText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.ink,
  },
  modalButtonPrimaryText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.surface,
  },
  disabled: {
    opacity: 0.55,
  },
});
