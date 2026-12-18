// #region Types
export type OnUrlUpdateFunction = (_: UrlUpdateEvent) => void;
export type UrlUpdateEvent = {
  searchParams: URLSearchParams;
  queryString: string;
  options: Required<AdapterOptions>;
};
// #endregion

// #region Functions
export declare function NuqsTestingAdapter({ resetUrlUpdateQueueOnMount, autoResetQueueOnUpdate, defaultOptions, processUrlSearchParams, rateLimitFactor, hasMemory, onUrlUpdate, children, searchParams: initialSearchParams }: TestingAdapterProps): React.ReactElement;
export declare function withNuqsTestingAdapter(_?: Omit<TestingAdapterProps, "children">): ({ children }: {
  children: React.ReactNode;
}) => React.ReactElement;
// #endregion

// #region Referenced (internal)
type TestingAdapterProps = Pick<AdapterInterface, "autoResetQueueOnUpdate"> & {
  searchParams?: string | Record<string, string> | URLSearchParams;
  onUrlUpdate?: OnUrlUpdateFunction;
  rateLimitFactor?: number;
  resetUrlUpdateQueueOnMount?: boolean;
  hasMemory?: boolean;
  children: React.ReactNode;
} & AdapterProps;
// #endregion
