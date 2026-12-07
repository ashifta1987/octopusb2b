export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      _migrations: {
        Row: {
          applied_at: string | null;
          name: string;
        };
        ComputedFields: never;
        Insert: {
          applied_at?: string | null;
          name: string;
        };
        Update: {
          applied_at?: string | null;
          name?: string;
        };
        Relationships: [];
      };
      account_managers: {
        Row: {
          assigned_at: string;
          assigned_by: string | null;
          customer_user_id: string | null;
          is_primary: boolean;
          org_id: string;
          reason: string | null;
          staff_user_id: string;
          team: string | null;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          assigned_at?: string;
          assigned_by?: string | null;
          customer_user_id?: string | null;
          is_primary?: boolean;
          org_id: string;
          reason?: string | null;
          staff_user_id: string;
          team?: string | null;
          trace_id?: string | null;
        };
        Update: {
          assigned_at?: string;
          assigned_by?: string | null;
          customer_user_id?: string | null;
          is_primary?: boolean;
          org_id?: string;
          reason?: string | null;
          staff_user_id?: string;
          team?: string | null;
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "account_managers_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: true;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      ad_campaigns: {
        Row: {
          body: string | null;
          created_at: string;
          created_by: string | null;
          currency: string;
          daily_budget_cents: number;
          fx_rate_id: string | null;
          headline: string;
          id: string;
          image_url: string | null;
          is_seed: boolean;
          link: string | null;
          max_cpc_cents: number;
          name: string;
          org_id: string | null;
          placement: string;
          rejection_reason: string | null;
          spent_today_cents: number;
          status: Database["public"]["Enums"]["campaign_status"];
          supplier_id: string | null;
          target_categories: string[] | null;
          target_countries: string[] | null;
        };
        ComputedFields: never;
        Insert: {
          body?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          daily_budget_cents: number;
          fx_rate_id?: string | null;
          headline: string;
          id?: string;
          image_url?: string | null;
          is_seed?: boolean;
          link?: string | null;
          max_cpc_cents: number;
          name: string;
          org_id?: string | null;
          placement: string;
          rejection_reason?: string | null;
          spent_today_cents?: number;
          status?: Database["public"]["Enums"]["campaign_status"];
          supplier_id?: string | null;
          target_categories?: string[] | null;
          target_countries?: string[] | null;
        };
        Update: {
          body?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          daily_budget_cents?: number;
          fx_rate_id?: string | null;
          headline?: string;
          id?: string;
          image_url?: string | null;
          is_seed?: boolean;
          link?: string | null;
          max_cpc_cents?: number;
          name?: string;
          org_id?: string | null;
          placement?: string;
          rejection_reason?: string | null;
          spent_today_cents?: number;
          status?: Database["public"]["Enums"]["campaign_status"];
          supplier_id?: string | null;
          target_categories?: string[] | null;
          target_countries?: string[] | null;
        };
        Relationships: [
          {
            foreignKeyName: "ad_campaigns_fx_rate_id_fkey";
            columns: ["fx_rate_id"];
            isOneToOne: false;
            referencedRelation: "fx_rates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "ad_campaigns_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "ad_campaigns_placement_fkey";
            columns: ["placement"];
            isOneToOne: false;
            referencedRelation: "ad_placements";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "ad_campaigns_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "ad_campaigns_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      ad_clicks: {
        Row: {
          campaign_id: string;
          charged_cents: number;
          created_at: string;
          currency: string;
          fingerprint: string;
          id: string;
          trace_id: string | null;
          valid: boolean;
        };
        ComputedFields: never;
        Insert: {
          campaign_id: string;
          charged_cents?: number;
          created_at?: string;
          currency?: string;
          fingerprint: string;
          id?: string;
          trace_id?: string | null;
          valid?: boolean;
        };
        Update: {
          campaign_id?: string;
          charged_cents?: number;
          created_at?: string;
          currency?: string;
          fingerprint?: string;
          id?: string;
          trace_id?: string | null;
          valid?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: "ad_clicks_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "ad_campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "ad_clicks_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "public_ads";
            referencedColumns: ["id"];
          },
        ];
      };
      ad_impressions: {
        Row: {
          campaign_id: string;
          count: number;
          day: string;
        };
        ComputedFields: never;
        Insert: {
          campaign_id: string;
          count?: number;
          day?: string;
        };
        Update: {
          campaign_id?: string;
          count?: number;
          day?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ad_impressions_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "ad_campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "ad_impressions_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "public_ads";
            referencedColumns: ["id"];
          },
        ];
      };
      ad_placements: {
        Row: {
          code: string;
          min_cpc_cents: number;
          name: string;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          min_cpc_cents?: number;
          name: string;
        };
        Update: {
          code?: string;
          min_cpc_cents?: number;
          name?: string;
        };
        Relationships: [];
      };
      addresses: {
        Row: {
          city: string | null;
          country: string;
          created_at: string;
          id: string;
          is_default: boolean;
          label: string | null;
          line1: string;
          line2: string | null;
          org_id: string;
          postal_code: string | null;
          region: string | null;
        };
        ComputedFields: never;
        Insert: {
          city?: string | null;
          country: string;
          created_at?: string;
          id?: string;
          is_default?: boolean;
          label?: string | null;
          line1: string;
          line2?: string | null;
          org_id: string;
          postal_code?: string | null;
          region?: string | null;
        };
        Update: {
          city?: string | null;
          country?: string;
          created_at?: string;
          id?: string;
          is_default?: boolean;
          label?: string | null;
          line1?: string;
          line2?: string | null;
          org_id?: string;
          postal_code?: string | null;
          region?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "addresses_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      ai_jobs: {
        Row: {
          created_at: string;
          created_by: string | null;
          id: string;
          input: Json | null;
          kind: string;
          org_id: string | null;
          output: Json | null;
          product_id: string | null;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          input?: Json | null;
          kind: string;
          org_id?: string | null;
          output?: Json | null;
          product_id?: string | null;
          status?: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          input?: Json | null;
          kind?: string;
          org_id?: string | null;
          output?: Json | null;
          product_id?: string | null;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ai_jobs_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "ai_jobs_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      api_clients: {
        Row: {
          client_id: string;
          created_at: string;
          created_by: string | null;
          id: string;
          name: string;
          org_id: string;
          revoked_at: string | null;
          scopes: string[];
        };
        ComputedFields: never;
        Insert: {
          client_id?: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          name: string;
          org_id: string;
          revoked_at?: string | null;
          scopes?: string[];
        };
        Update: {
          client_id?: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          name?: string;
          org_id?: string;
          revoked_at?: string | null;
          scopes?: string[];
        };
        Relationships: [
          {
            foreignKeyName: "api_clients_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      api_keys: {
        Row: {
          client_id: string;
          created_at: string;
          id: string;
          key_hash: string;
          last_used_at: string | null;
          mode: string;
          org_id: string;
          prefix: string;
          revoked_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          client_id: string;
          created_at?: string;
          id?: string;
          key_hash: string;
          last_used_at?: string | null;
          mode: string;
          org_id: string;
          prefix: string;
          revoked_at?: string | null;
        };
        Update: {
          client_id?: string;
          created_at?: string;
          id?: string;
          key_hash?: string;
          last_used_at?: string | null;
          mode?: string;
          org_id?: string;
          prefix?: string;
          revoked_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "api_keys_client_id_fkey";
            columns: ["client_id"];
            isOneToOne: false;
            referencedRelation: "api_clients";
            referencedColumns: ["id"];
          },
        ];
      };
      approvals: {
        Row: {
          amount_cents: number;
          approver: string;
          assigned_to: string | null;
          created_at: string;
          currency: string;
          decided_at: string | null;
          decided_by: string | null;
          id: string;
          margin_pct: number | null;
          note: string | null;
          org_id: string;
          reason: string | null;
          ref_id: string;
          ref_type: string;
          requested_by: string | null;
          service: string;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          amount_cents?: number;
          approver: string;
          assigned_to?: string | null;
          created_at?: string;
          currency?: string;
          decided_at?: string | null;
          decided_by?: string | null;
          id?: string;
          margin_pct?: number | null;
          note?: string | null;
          org_id: string;
          reason?: string | null;
          ref_id: string;
          ref_type: string;
          requested_by?: string | null;
          service: string;
          status?: string;
        };
        Update: {
          amount_cents?: number;
          approver?: string;
          assigned_to?: string | null;
          created_at?: string;
          currency?: string;
          decided_at?: string | null;
          decided_by?: string | null;
          id?: string;
          margin_pct?: number | null;
          note?: string | null;
          org_id?: string;
          reason?: string | null;
          ref_id?: string;
          ref_type?: string;
          requested_by?: string | null;
          service?: string;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "approvals_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      assistant_feedback: {
        Row: {
          created_at: string;
          id: string;
          message_id: string;
          note: string | null;
          org_id: string;
          thumbs_up: boolean;
          user_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          message_id: string;
          note?: string | null;
          org_id: string;
          thumbs_up: boolean;
          user_id?: string | null;
        };
        Update: {
          created_at?: string;
          id?: string;
          message_id?: string;
          note?: string | null;
          org_id?: string;
          thumbs_up?: boolean;
          user_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "assistant_feedback_message_id_fkey";
            columns: ["message_id"];
            isOneToOne: false;
            referencedRelation: "assistant_messages";
            referencedColumns: ["id"];
          },
        ];
      };
      assistant_messages: {
        Row: {
          author: Database["public"]["Enums"]["assistant_author"];
          author_user_id: string | null;
          confidence: number | null;
          content: string;
          created_at: string;
          hidden_from_customer: boolean;
          id: string;
          is_seed: boolean;
          latency_ms: number | null;
          org_id: string;
          session_id: string;
          tokens: number | null;
          tools_called: NonNullable<Json>;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          author: Database["public"]["Enums"]["assistant_author"];
          author_user_id?: string | null;
          confidence?: number | null;
          content: string;
          created_at?: string;
          hidden_from_customer?: boolean;
          id?: string;
          is_seed?: boolean;
          latency_ms?: number | null;
          org_id: string;
          session_id: string;
          tokens?: number | null;
          tools_called?: NonNullable<Json>;
          trace_id?: string | null;
        };
        Update: {
          author?: Database["public"]["Enums"]["assistant_author"];
          author_user_id?: string | null;
          confidence?: number | null;
          content?: string;
          created_at?: string;
          hidden_from_customer?: boolean;
          id?: string;
          is_seed?: boolean;
          latency_ms?: number | null;
          org_id?: string;
          session_id?: string;
          tokens?: number | null;
          tools_called?: NonNullable<Json>;
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "assistant_messages_session_id_fkey";
            columns: ["session_id"];
            isOneToOne: false;
            referencedRelation: "assistant_queue_view";
            referencedColumns: ["session_id"];
          },
          {
            foreignKeyName: "assistant_messages_session_id_fkey";
            columns: ["session_id"];
            isOneToOne: false;
            referencedRelation: "assistant_session_mine_view";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "assistant_messages_session_id_fkey";
            columns: ["session_id"];
            isOneToOne: false;
            referencedRelation: "assistant_sessions";
            referencedColumns: ["id"];
          },
        ];
      };
      assistant_sessions: {
        Row: {
          channel: string;
          customer_user_id: string | null;
          ended_at: string | null;
          escalation_id: string | null;
          id: string;
          is_seed: boolean;
          last_message_at: string;
          low_confidence_turns: number;
          org_id: string;
          page_context: string | null;
          started_at: string;
          status: string;
          title: string | null;
        };
        ComputedFields: never;
        Insert: {
          channel?: string;
          customer_user_id?: string | null;
          ended_at?: string | null;
          escalation_id?: string | null;
          id?: string;
          is_seed?: boolean;
          last_message_at?: string;
          low_confidence_turns?: number;
          org_id: string;
          page_context?: string | null;
          started_at?: string;
          status?: string;
          title?: string | null;
        };
        Update: {
          channel?: string;
          customer_user_id?: string | null;
          ended_at?: string | null;
          escalation_id?: string | null;
          id?: string;
          is_seed?: boolean;
          last_message_at?: string;
          low_confidence_turns?: number;
          org_id?: string;
          page_context?: string | null;
          started_at?: string;
          status?: string;
          title?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "assistant_sessions_escalation_fk";
            columns: ["escalation_id"];
            isOneToOne: false;
            referencedRelation: "assistant_queue_view";
            referencedColumns: ["escalation_id"];
          },
          {
            foreignKeyName: "assistant_sessions_escalation_fk";
            columns: ["escalation_id"];
            isOneToOne: false;
            referencedRelation: "escalations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "assistant_sessions_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      audit_log: {
        Row: {
          action: string;
          actor_id: string | null;
          actor_kind: string | null;
          after: Json | null;
          before: Json | null;
          created_at: string;
          details: Json | null;
          division_id: string | null;
          entity: string | null;
          entity_id: string | null;
          id: number;
          org_id: string | null;
          service: string | null;
          trace_id: string | null;
          txid: number | null;
          division_of_audit: string | null;
        };
        ComputedFields: "division_of_audit";
        Insert: {
          action: string;
          actor_id?: string | null;
          actor_kind?: string | null;
          after?: Json | null;
          before?: Json | null;
          created_at?: string;
          details?: Json | null;
          division_id?: string | null;
          entity?: string | null;
          entity_id?: string | null;
          id?: number;
          org_id?: string | null;
          service?: string | null;
          trace_id?: string | null;
          txid?: number | null;
        };
        Update: {
          action?: string;
          actor_id?: string | null;
          actor_kind?: string | null;
          after?: Json | null;
          before?: Json | null;
          created_at?: string;
          details?: Json | null;
          division_id?: string | null;
          entity?: string | null;
          entity_id?: string | null;
          id?: number;
          org_id?: string | null;
          service?: string | null;
          trace_id?: string | null;
          txid?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "audit_log_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
        ];
      };
      auth_lockouts: {
        Row: {
          email: string;
          failed_count: number;
          kind: string | null;
          last_failed_at: string | null;
          locked_until: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          email: string;
          failed_count?: number;
          kind?: string | null;
          last_failed_at?: string | null;
          locked_until?: string | null;
          updated_at?: string;
        };
        Update: {
          email?: string;
          failed_count?: number;
          kind?: string | null;
          last_failed_at?: string | null;
          locked_until?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      auth_rate_limits: {
        Row: {
          bucket: string;
          hits: number;
          window_start: string;
        };
        ComputedFields: never;
        Insert: {
          bucket: string;
          hits?: number;
          window_start?: string;
        };
        Update: {
          bucket?: string;
          hits?: number;
          window_start?: string;
        };
        Relationships: [];
      };
      backup_files: {
        Row: {
          backup_id: string;
          bucket: string | null;
          created_at: string;
          id: string;
          kind: string;
          path: string;
          sha256: string | null;
          size_bytes: number | null;
        };
        ComputedFields: never;
        Insert: {
          backup_id: string;
          bucket?: string | null;
          created_at?: string;
          id?: string;
          kind: string;
          path: string;
          sha256?: string | null;
          size_bytes?: number | null;
        };
        Update: {
          backup_id?: string;
          bucket?: string | null;
          created_at?: string;
          id?: string;
          kind?: string;
          path?: string;
          sha256?: string | null;
          size_bytes?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "backup_files_backup_id_fkey";
            columns: ["backup_id"];
            isOneToOne: false;
            referencedRelation: "backups";
            referencedColumns: ["id"];
          },
        ];
      };
      backups: {
        Row: {
          checksum_ok: boolean | null;
          code: string;
          created_at: string;
          created_by: string | null;
          error: string | null;
          expires_at: string | null;
          finished_at: string | null;
          github_run_id: string | null;
          id: string;
          includes: NonNullable<Json>;
          is_seed: boolean;
          kind: string;
          location: string | null;
          manifest: Json | null;
          migration_version: string | null;
          note: string | null;
          progress: number;
          retention_class: string;
          size_bytes: number | null;
          started_at: string | null;
          status: string;
          trace_id: string | null;
          trigger: string;
        };
        ComputedFields: never;
        Insert: {
          checksum_ok?: boolean | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          error?: string | null;
          expires_at?: string | null;
          finished_at?: string | null;
          github_run_id?: string | null;
          id?: string;
          includes?: NonNullable<Json>;
          is_seed?: boolean;
          kind?: string;
          location?: string | null;
          manifest?: Json | null;
          migration_version?: string | null;
          note?: string | null;
          progress?: number;
          retention_class?: string;
          size_bytes?: number | null;
          started_at?: string | null;
          status?: string;
          trace_id?: string | null;
          trigger?: string;
        };
        Update: {
          checksum_ok?: boolean | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          error?: string | null;
          expires_at?: string | null;
          finished_at?: string | null;
          github_run_id?: string | null;
          id?: string;
          includes?: NonNullable<Json>;
          is_seed?: boolean;
          kind?: string;
          location?: string | null;
          manifest?: Json | null;
          migration_version?: string | null;
          note?: string | null;
          progress?: number;
          retention_class?: string;
          size_bytes?: number | null;
          started_at?: string | null;
          status?: string;
          trace_id?: string | null;
          trigger?: string;
        };
        Relationships: [];
      };
      banner_events: {
        Row: {
          banner_id: string | null;
          event: string;
          id: number;
          region: string | null;
          slot: string;
          ts: string;
        };
        ComputedFields: never;
        Insert: {
          banner_id?: string | null;
          event: string;
          id?: number;
          region?: string | null;
          slot: string;
          ts?: string;
        };
        Update: {
          banner_id?: string | null;
          event?: string;
          id?: number;
          region?: string | null;
          slot?: string;
          ts?: string;
        };
        Relationships: [
          {
            foreignKeyName: "banner_events_banner_id_fkey";
            columns: ["banner_id"];
            isOneToOne: false;
            referencedRelation: "home_banners";
            referencedColumns: ["id"];
          },
        ];
      };
      banners: {
        Row: {
          active: boolean;
          id: string;
          image_url: string | null;
          link: string | null;
          placement: string;
          sort: number;
          subtitle: string | null;
          title: string | null;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          id?: string;
          image_url?: string | null;
          link?: string | null;
          placement: string;
          sort?: number;
          subtitle?: string | null;
          title?: string | null;
        };
        Update: {
          active?: boolean;
          id?: string;
          image_url?: string | null;
          link?: string | null;
          placement?: string;
          sort?: number;
          subtitle?: string | null;
          title?: string | null;
        };
        Relationships: [];
      };
      branches: {
        Row: {
          active: boolean;
          address: string | null;
          badge: string | null;
          city: string | null;
          city_local: string | null;
          country: string | null;
          created_at: string;
          description: string | null;
          email: string | null;
          hours: string | null;
          id: string;
          is_hq: boolean;
          name: string;
          phone: string | null;
          province: string | null;
          sort: number;
          specialities: string[];
          tagline: string | null;
          tone: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          address?: string | null;
          badge?: string | null;
          city?: string | null;
          city_local?: string | null;
          country?: string | null;
          created_at?: string;
          description?: string | null;
          email?: string | null;
          hours?: string | null;
          id?: string;
          is_hq?: boolean;
          name: string;
          phone?: string | null;
          province?: string | null;
          sort?: number;
          specialities?: string[];
          tagline?: string | null;
          tone?: string;
        };
        Update: {
          active?: boolean;
          address?: string | null;
          badge?: string | null;
          city?: string | null;
          city_local?: string | null;
          country?: string | null;
          created_at?: string;
          description?: string | null;
          email?: string | null;
          hours?: string | null;
          id?: string;
          is_hq?: boolean;
          name?: string;
          phone?: string | null;
          province?: string | null;
          sort?: number;
          specialities?: string[];
          tagline?: string | null;
          tone?: string;
        };
        Relationships: [];
      };
      brand_projects: {
        Row: {
          admin_emailed_at: string | null;
          artwork_route: string | null;
          brand_carriers: string[];
          brand_name: string | null;
          bulk_country: string | null;
          closed_from: string | null;
          colours: string | null;
          created_at: string;
          created_by: string | null;
          division_id: string;
          id: string;
          logo_paths: string[];
          markets: string[];
          method: string | null;
          needed_by: string | null;
          note: string | null;
          org_id: string;
          packaging: string | null;
          product_id: string | null;
          product_link: string | null;
          quantity: number | null;
          ref: string;
          status: string;
          status_changed_at: string | null;
          stock_destination: string | null;
          stores: string[];
        };
        ComputedFields: never;
        Insert: {
          admin_emailed_at?: string | null;
          artwork_route?: string | null;
          brand_carriers?: string[];
          brand_name?: string | null;
          bulk_country?: string | null;
          closed_from?: string | null;
          colours?: string | null;
          created_at?: string;
          created_by?: string | null;
          division_id: string;
          id?: string;
          logo_paths?: string[];
          markets?: string[];
          method?: string | null;
          needed_by?: string | null;
          note?: string | null;
          org_id: string;
          packaging?: string | null;
          product_id?: string | null;
          product_link?: string | null;
          quantity?: number | null;
          ref: string;
          status?: string;
          status_changed_at?: string | null;
          stock_destination?: string | null;
          stores?: string[];
        };
        Update: {
          admin_emailed_at?: string | null;
          artwork_route?: string | null;
          brand_carriers?: string[];
          brand_name?: string | null;
          bulk_country?: string | null;
          closed_from?: string | null;
          colours?: string | null;
          created_at?: string;
          created_by?: string | null;
          division_id?: string;
          id?: string;
          logo_paths?: string[];
          markets?: string[];
          method?: string | null;
          needed_by?: string | null;
          note?: string | null;
          org_id?: string;
          packaging?: string | null;
          product_id?: string | null;
          product_link?: string | null;
          quantity?: number | null;
          ref?: string;
          status?: string;
          status_changed_at?: string | null;
          stock_destination?: string | null;
          stores?: string[];
        };
        Relationships: [
          {
            foreignKeyName: "brand_projects_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "brand_projects_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "brand_projects_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "brand_projects_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      carrier_tracking_names: {
        Row: {
          carrier: string;
          company_name: string;
          note: string | null;
          platform: string;
          updated_at: string;
          updated_by: string | null;
          url_template: string | null;
          use_branded_link: boolean;
        };
        ComputedFields: never;
        Insert: {
          carrier: string;
          company_name?: string;
          note?: string | null;
          platform: string;
          updated_at?: string;
          updated_by?: string | null;
          url_template?: string | null;
          use_branded_link?: boolean;
        };
        Update: {
          carrier?: string;
          company_name?: string;
          note?: string | null;
          platform?: string;
          updated_at?: string;
          updated_by?: string | null;
          url_template?: string | null;
          use_branded_link?: boolean;
        };
        Relationships: [];
      };
      carriers: {
        Row: {
          active: boolean;
          code: string;
          name: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          code: string;
          name: string;
        };
        Update: {
          active?: boolean;
          code?: string;
          name?: string;
        };
        Relationships: [];
      };
      categories: {
        Row: {
          active: boolean;
          created_at: string;
          hs_code: string | null;
          id: string;
          is_seed: boolean;
          level: number;
          name: string;
          parent_id: string | null;
          slug: string;
          sort: number;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          created_at?: string;
          hs_code?: string | null;
          id?: string;
          is_seed?: boolean;
          level: number;
          name: string;
          parent_id?: string | null;
          slug: string;
          sort?: number;
        };
        Update: {
          active?: boolean;
          created_at?: string;
          hs_code?: string | null;
          id?: string;
          is_seed?: boolean;
          level?: number;
          name?: string;
          parent_id?: string | null;
          slug?: string;
          sort?: number;
        };
        Relationships: [
          {
            foreignKeyName: "categories_parent_id_fkey";
            columns: ["parent_id"];
            isOneToOne: false;
            referencedRelation: "categories";
            referencedColumns: ["id"];
          },
        ];
      };
      certificates: {
        Row: {
          created_at: string;
          expires_at: string | null;
          id: string;
          issuer: string | null;
          name: string;
          number: string | null;
          status: Database["public"]["Enums"]["certificate_status"];
          storage_path: string | null;
          supplier_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          expires_at?: string | null;
          id?: string;
          issuer?: string | null;
          name: string;
          number?: string | null;
          status?: Database["public"]["Enums"]["certificate_status"];
          storage_path?: string | null;
          supplier_id?: string | null;
        };
        Update: {
          created_at?: string;
          expires_at?: string | null;
          id?: string;
          issuer?: string | null;
          name?: string;
          number?: string | null;
          status?: Database["public"]["Enums"]["certificate_status"];
          storage_path?: string | null;
          supplier_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "certificates_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "certificates_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      company_bank_accounts: {
        Row: {
          account_holder: string;
          account_number: string;
          active: boolean;
          bank_address: string | null;
          bank_name: string;
          created_at: string;
          currency: string;
          id: string;
          intermediary: string | null;
          legal_entity_id: string;
          notes: string | null;
          routing_code: string | null;
          swift: string | null;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          account_holder: string;
          account_number: string;
          active?: boolean;
          bank_address?: string | null;
          bank_name: string;
          created_at?: string;
          currency: string;
          id?: string;
          intermediary?: string | null;
          legal_entity_id?: string;
          notes?: string | null;
          routing_code?: string | null;
          swift?: string | null;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          account_holder?: string;
          account_number?: string;
          active?: boolean;
          bank_address?: string | null;
          bank_name?: string;
          created_at?: string;
          currency?: string;
          id?: string;
          intermediary?: string | null;
          legal_entity_id?: string;
          notes?: string | null;
          routing_code?: string | null;
          swift?: string | null;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "company_bank_accounts_legal_entity_id_fkey";
            columns: ["legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["id"];
          },
        ];
      };
      company_interests: {
        Row: {
          created_at: string;
          org_id: string;
          service: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          org_id: string;
          service: string;
        };
        Update: {
          created_at?: string;
          org_id?: string;
          service?: string;
        };
        Relationships: [
          {
            foreignKeyName: "company_interests_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      company_profile: {
        Row: {
          address: string | null;
          address_cn: string | null;
          brand: string | null;
          contact_person: string | null;
          email: string | null;
          governing_law: string | null;
          id: number;
          legal_name: string;
          legal_name_ar: string | null;
          legal_name_cn: string | null;
          phone: string | null;
          registered_in: string | null;
          registration_no: string | null;
          tagline: string | null;
          tax_id: string | null;
          updated_at: string;
          website: string | null;
          whatsapp: string | null;
        };
        ComputedFields: never;
        Insert: {
          address?: string | null;
          address_cn?: string | null;
          brand?: string | null;
          contact_person?: string | null;
          email?: string | null;
          governing_law?: string | null;
          id?: number;
          legal_name: string;
          legal_name_ar?: string | null;
          legal_name_cn?: string | null;
          phone?: string | null;
          registered_in?: string | null;
          registration_no?: string | null;
          tagline?: string | null;
          tax_id?: string | null;
          updated_at?: string;
          website?: string | null;
          whatsapp?: string | null;
        };
        Update: {
          address?: string | null;
          address_cn?: string | null;
          brand?: string | null;
          contact_person?: string | null;
          email?: string | null;
          governing_law?: string | null;
          id?: number;
          legal_name?: string;
          legal_name_ar?: string | null;
          legal_name_cn?: string | null;
          phone?: string | null;
          registered_in?: string | null;
          registration_no?: string | null;
          tagline?: string | null;
          tax_id?: string | null;
          updated_at?: string;
          website?: string | null;
          whatsapp?: string | null;
        };
        Relationships: [];
      };
      company_services: {
        Row: {
          division_id: string;
          ended_at: string | null;
          org_id: string;
          plan: string | null;
          service: string;
          started_at: string | null;
          status: string;
          status_reason: string | null;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          division_id: string;
          ended_at?: string | null;
          org_id: string;
          plan?: string | null;
          service: string;
          started_at?: string | null;
          status?: string;
          status_reason?: string | null;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          division_id?: string;
          ended_at?: string | null;
          org_id?: string;
          plan?: string | null;
          service?: string;
          started_at?: string | null;
          status?: string;
          status_reason?: string | null;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "company_services_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "company_services_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      content_blocks: {
        Row: {
          key: string;
          status: Database["public"]["Enums"]["content_status"];
          updated_at: string;
          updated_by: string | null;
          value: string;
        };
        ComputedFields: never;
        Insert: {
          key: string;
          status?: Database["public"]["Enums"]["content_status"];
          updated_at?: string;
          updated_by?: string | null;
          value: string;
        };
        Update: {
          key?: string;
          status?: Database["public"]["Enums"]["content_status"];
          updated_at?: string;
          updated_by?: string | null;
          value?: string;
        };
        Relationships: [];
      };
      content_versions: {
        Row: {
          created_at: string;
          created_by: string | null;
          entity: string;
          entity_id: string;
          id: string;
          snapshot: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          entity: string;
          entity_id: string;
          id?: string;
          snapshot: NonNullable<Json>;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          entity?: string;
          entity_id?: string;
          id?: string;
          snapshot?: NonNullable<Json>;
        };
        Relationships: [];
      };
      credit_reservations: {
        Row: {
          amount_cents: number;
          created_at: string;
          created_by: string | null;
          credit_terms_id: string;
          currency: string;
          division_id: string;
          id: string;
          idempotency_key: string;
          invoice_id: string | null;
          invoice_trigger: string;
          invoiced_at: string | null;
          net_days: number;
          order_id: string | null;
          org_id: string;
          released_at: string | null;
          service: string;
          status: string;
          target_id: string;
          target_type: string;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          created_at?: string;
          created_by?: string | null;
          credit_terms_id: string;
          currency?: string;
          division_id: string;
          id?: string;
          idempotency_key: string;
          invoice_id?: string | null;
          invoice_trigger?: string;
          invoiced_at?: string | null;
          net_days: number;
          order_id?: string | null;
          org_id: string;
          released_at?: string | null;
          service: string;
          status?: string;
          target_id: string;
          target_type: string;
        };
        Update: {
          amount_cents?: number;
          created_at?: string;
          created_by?: string | null;
          credit_terms_id?: string;
          currency?: string;
          division_id?: string;
          id?: string;
          idempotency_key?: string;
          invoice_id?: string | null;
          invoice_trigger?: string;
          invoiced_at?: string | null;
          net_days?: number;
          order_id?: string | null;
          org_id?: string;
          released_at?: string | null;
          service?: string;
          status?: string;
          target_id?: string;
          target_type?: string;
        };
        Relationships: [
          {
            foreignKeyName: "credit_reservations_credit_terms_id_fkey";
            columns: ["credit_terms_id"];
            isOneToOne: false;
            referencedRelation: "customer_credit_terms";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "credit_reservations_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "credit_reservations_invoice_id_fkey";
            columns: ["invoice_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "credit_reservations_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "order_factory";
            referencedColumns: ["order_id"];
          },
          {
            foreignKeyName: "credit_reservations_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "credit_reservations_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      currency_switch_requests: {
        Row: {
          applied_at: string | null;
          approved_at: string | null;
          approved_by: string | null;
          cancelled_at: string | null;
          created_at: string;
          effective_at: string;
          from_currency: string;
          fx_rate_id: string | null;
          id: string;
          impact: Json | null;
          note: string | null;
          rate: number;
          requested_by: string;
          status: Database["public"]["Enums"]["currency_switch_status"];
          to_currency: string;
          trace_id: string | null;
          wallet_option: string;
        };
        ComputedFields: never;
        Insert: {
          applied_at?: string | null;
          approved_at?: string | null;
          approved_by?: string | null;
          cancelled_at?: string | null;
          created_at?: string;
          effective_at?: string;
          from_currency: string;
          fx_rate_id?: string | null;
          id?: string;
          impact?: Json | null;
          note?: string | null;
          rate: number;
          requested_by: string;
          status?: Database["public"]["Enums"]["currency_switch_status"];
          to_currency: string;
          trace_id?: string | null;
          wallet_option?: string;
        };
        Update: {
          applied_at?: string | null;
          approved_at?: string | null;
          approved_by?: string | null;
          cancelled_at?: string | null;
          created_at?: string;
          effective_at?: string;
          from_currency?: string;
          fx_rate_id?: string | null;
          id?: string;
          impact?: Json | null;
          note?: string | null;
          rate?: number;
          requested_by?: string;
          status?: Database["public"]["Enums"]["currency_switch_status"];
          to_currency?: string;
          trace_id?: string | null;
          wallet_option?: string;
        };
        Relationships: [
          {
            foreignKeyName: "currency_switch_requests_fx_rate_id_fkey";
            columns: ["fx_rate_id"];
            isOneToOne: false;
            referencedRelation: "fx_rates";
            referencedColumns: ["id"];
          },
        ];
      };
      customer_credit_terms: {
        Row: {
          approved_at: string | null;
          approved_by: string | null;
          created_at: string;
          credit_limit_cents: number;
          currency: string;
          division_id: string | null;
          id: string;
          net_days: number;
          note: string | null;
          org_id: string;
          overdue_blocked: boolean;
          proposed_at: string;
          proposed_by: string;
          status: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          approved_at?: string | null;
          approved_by?: string | null;
          created_at?: string;
          credit_limit_cents: number;
          currency?: string;
          division_id?: string | null;
          id?: string;
          net_days?: number;
          note?: string | null;
          org_id: string;
          overdue_blocked?: boolean;
          proposed_at?: string;
          proposed_by: string;
          status?: string;
          updated_at?: string;
        };
        Update: {
          approved_at?: string | null;
          approved_by?: string | null;
          created_at?: string;
          credit_limit_cents?: number;
          currency?: string;
          division_id?: string | null;
          id?: string;
          net_days?: number;
          note?: string | null;
          org_id?: string;
          overdue_blocked?: boolean;
          proposed_at?: string;
          proposed_by?: string;
          status?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "customer_credit_terms_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "customer_credit_terms_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      customer_limits: {
        Row: {
          max_month_cents: number | null;
          max_order_cents: number | null;
          min_margin_pct: number | null;
          org_id: string;
          set_at: string;
          set_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          max_month_cents?: number | null;
          max_order_cents?: number | null;
          min_margin_pct?: number | null;
          org_id: string;
          set_at?: string;
          set_by?: string | null;
        };
        Update: {
          max_month_cents?: number | null;
          max_order_cents?: number | null;
          min_margin_pct?: number | null;
          org_id?: string;
          set_at?: string;
          set_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "customer_limits_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: true;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      customer_payment_methods: {
        Row: {
          consented_at: string | null;
          consented_for_recurring: boolean;
          created_at: string;
          id: string;
          is_default: boolean;
          label: string;
          method_kind: string;
          org_id: string;
          provider: string;
          provider_customer_id: string;
          provider_payment_method_id: string;
        };
        ComputedFields: never;
        Insert: {
          consented_at?: string | null;
          consented_for_recurring?: boolean;
          created_at?: string;
          id?: string;
          is_default?: boolean;
          label?: string;
          method_kind?: string;
          org_id: string;
          provider: string;
          provider_customer_id: string;
          provider_payment_method_id: string;
        };
        Update: {
          consented_at?: string | null;
          consented_for_recurring?: boolean;
          created_at?: string;
          id?: string;
          is_default?: boolean;
          label?: string;
          method_kind?: string;
          org_id?: string;
          provider?: string;
          provider_customer_id?: string;
          provider_payment_method_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "customer_payment_methods_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      customs_policy: {
        Row: {
          approved_by: string | null;
          block_below_pct: number | null;
          created_at: string;
          division_id: string;
          effective_from: string | null;
          id: string;
          note: string | null;
          proposed_by: string;
          reject_reason: string | null;
          shipping_in_declared_value: string;
          status: string;
          superseded_at: string | null;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          approved_by?: string | null;
          block_below_pct?: number | null;
          created_at?: string;
          division_id?: string;
          effective_from?: string | null;
          id?: string;
          note?: string | null;
          proposed_by: string;
          reject_reason?: string | null;
          shipping_in_declared_value?: string;
          status?: string;
          superseded_at?: string | null;
          version: number;
        };
        Update: {
          approved_by?: string | null;
          block_below_pct?: number | null;
          created_at?: string;
          division_id?: string;
          effective_from?: string | null;
          id?: string;
          note?: string | null;
          proposed_by?: string;
          reject_reason?: string | null;
          shipping_in_declared_value?: string;
          status?: string;
          superseded_at?: string | null;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "customs_policy_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
        ];
      };
      data_exports: {
        Row: {
          code: string;
          created_at: string;
          created_by: string | null;
          date_from: string | null;
          date_to: string | null;
          email_link: boolean;
          error: string | null;
          expires_at: string | null;
          file_path: string | null;
          finished_at: string | null;
          format: string;
          id: string;
          modules: string[];
          row_counts: Json | null;
          size_bytes: number | null;
          status: string;
          title: string | null;
          trigger: string;
        };
        ComputedFields: never;
        Insert: {
          code?: string;
          created_at?: string;
          created_by?: string | null;
          date_from?: string | null;
          date_to?: string | null;
          email_link?: boolean;
          error?: string | null;
          expires_at?: string | null;
          file_path?: string | null;
          finished_at?: string | null;
          format: string;
          id?: string;
          modules: string[];
          row_counts?: Json | null;
          size_bytes?: number | null;
          status?: string;
          title?: string | null;
          trigger?: string;
        };
        Update: {
          code?: string;
          created_at?: string;
          created_by?: string | null;
          date_from?: string | null;
          date_to?: string | null;
          email_link?: boolean;
          error?: string | null;
          expires_at?: string | null;
          file_path?: string | null;
          finished_at?: string | null;
          format?: string;
          id?: string;
          modules?: string[];
          row_counts?: Json | null;
          size_bytes?: number | null;
          status?: string;
          title?: string | null;
          trigger?: string;
        };
        Relationships: [];
      };
      demo_rows: {
        Row: {
          batch: string;
          created_at: string;
          row_key: string;
          tbl: string;
        };
        ComputedFields: never;
        Insert: {
          batch: string;
          created_at?: string;
          row_key: string;
          tbl: string;
        };
        Update: {
          batch?: string;
          created_at?: string;
          row_key?: string;
          tbl?: string;
        };
        Relationships: [];
      };
      distributor_suppliers: {
        Row: {
          distributor_id: string;
          supplier_id: string;
        };
        ComputedFields: never;
        Insert: {
          distributor_id: string;
          supplier_id: string;
        };
        Update: {
          distributor_id?: string;
          supplier_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "distributor_suppliers_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "distributor_suppliers_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      division_members: {
        Row: {
          created_at: string;
          created_by: string | null;
          division_id: string;
          role: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          division_id: string;
          role: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          division_id?: string;
          role?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "division_members_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
        ];
      };
      divisions: {
        Row: {
          code: string;
          created_at: string;
          id: string;
          logo_key: string;
          name: string;
          sort_order: number;
          status: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          created_at?: string;
          id?: string;
          logo_key: string;
          name: string;
          sort_order: number;
          status?: string;
          updated_at?: string;
        };
        Update: {
          code?: string;
          created_at?: string;
          id?: string;
          logo_key?: string;
          name?: string;
          sort_order?: number;
          status?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      document_counters: {
        Row: {
          entity_id: string;
          last_value: number;
          series: string;
          updated_at: string;
          year: number;
        };
        ComputedFields: never;
        Insert: {
          entity_id?: string;
          last_value?: number;
          series: string;
          updated_at?: string;
          year: number;
        };
        Update: {
          entity_id?: string;
          last_value?: number;
          series?: string;
          updated_at?: string;
          year?: number;
        };
        Relationships: [
          {
            foreignKeyName: "document_counters_entity_id_fkey";
            columns: ["entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["id"];
          },
        ];
      };
      document_payments: {
        Row: {
          amount_cents: number;
          created_at: string;
          created_by: string | null;
          currency: string;
          document_id: string;
          id: string;
          idempotency_key: string;
          invoice_id: string | null;
          journal_id: string | null;
          legal_entity_id: string;
          method: string;
          org_id: string;
          reference: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          created_at?: string;
          created_by?: string | null;
          currency: string;
          document_id: string;
          id?: string;
          idempotency_key: string;
          invoice_id?: string | null;
          journal_id?: string | null;
          legal_entity_id?: string;
          method: string;
          org_id: string;
          reference?: string | null;
        };
        Update: {
          amount_cents?: number;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          document_id?: string;
          id?: string;
          idempotency_key?: string;
          invoice_id?: string | null;
          journal_id?: string | null;
          legal_entity_id?: string;
          method?: string;
          org_id?: string;
          reference?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "document_payments_document_id_fkey";
            columns: ["document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "document_payments_invoice_id_fkey";
            columns: ["invoice_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "document_payments_journal_id_fkey";
            columns: ["journal_id"];
            isOneToOne: false;
            referencedRelation: "journals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "document_payments_legal_entity_id_fkey";
            columns: ["legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "document_payments_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      documents: {
        Row: {
          amount_cents: number | null;
          created_at: string;
          credit_terms_days: number | null;
          currency: string;
          data: Json | null;
          division_id: string | null;
          doc_type: string;
          due_at: string | null;
          emailed_at: string | null;
          from_proforma_id: string | null;
          id: string;
          is_seed: boolean;
          last_reminder_stage: string | null;
          legal_entity_id: string;
          number: string;
          order_id: string | null;
          org_id: string | null;
          original_document_id: string | null;
          paid_cents: number;
          payment_option: string | null;
          pdf_path: string | null;
          status: string | null;
          subtotal_cents: number | null;
          supplier_id: string | null;
          trace_id: string | null;
          vat_cents: number;
          vat_label: string | null;
          vat_rate_bp: number;
          division_of_document: string | null;
        };
        ComputedFields: "division_of_document";
        Insert: {
          amount_cents?: number | null;
          created_at?: string;
          credit_terms_days?: number | null;
          currency?: string;
          data?: Json | null;
          division_id?: string | null;
          doc_type: string;
          due_at?: string | null;
          emailed_at?: string | null;
          from_proforma_id?: string | null;
          id?: string;
          is_seed?: boolean;
          last_reminder_stage?: string | null;
          legal_entity_id?: string;
          number: string;
          order_id?: string | null;
          org_id?: string | null;
          original_document_id?: string | null;
          paid_cents?: number;
          payment_option?: string | null;
          pdf_path?: string | null;
          status?: string | null;
          subtotal_cents?: number | null;
          supplier_id?: string | null;
          trace_id?: string | null;
          vat_cents?: number;
          vat_label?: string | null;
          vat_rate_bp?: number;
        };
        Update: {
          amount_cents?: number | null;
          created_at?: string;
          credit_terms_days?: number | null;
          currency?: string;
          data?: Json | null;
          division_id?: string | null;
          doc_type?: string;
          due_at?: string | null;
          emailed_at?: string | null;
          from_proforma_id?: string | null;
          id?: string;
          is_seed?: boolean;
          last_reminder_stage?: string | null;
          legal_entity_id?: string;
          number?: string;
          order_id?: string | null;
          org_id?: string | null;
          original_document_id?: string | null;
          paid_cents?: number;
          payment_option?: string | null;
          pdf_path?: string | null;
          status?: string | null;
          subtotal_cents?: number | null;
          supplier_id?: string | null;
          trace_id?: string | null;
          vat_cents?: number;
          vat_label?: string | null;
          vat_rate_bp?: number;
        };
        Relationships: [
          {
            foreignKeyName: "documents_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "documents_from_proforma_id_fkey";
            columns: ["from_proforma_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "documents_legal_entity_id_fkey";
            columns: ["legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "documents_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "order_factory";
            referencedColumns: ["order_id"];
          },
          {
            foreignKeyName: "documents_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "documents_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "documents_original_document_id_fkey";
            columns: ["original_document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "documents_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "documents_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      domain_event_consumptions: {
        Row: {
          consumer: string;
          event_id: string;
          outcome: string;
          processed_at: string;
        };
        ComputedFields: never;
        Insert: {
          consumer: string;
          event_id: string;
          outcome?: string;
          processed_at?: string;
        };
        Update: {
          consumer?: string;
          event_id?: string;
          outcome?: string;
          processed_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "domain_event_consumptions_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: false;
            referencedRelation: "domain_events";
            referencedColumns: ["id"];
          },
        ];
      };
      domain_events: {
        Row: {
          aggregate_id: string;
          aggregate_type: string;
          attempts: number;
          available_at: string;
          created_at: string;
          db_status: string;
          division_id: string | null;
          event_type: string;
          external_status: string;
          id: string;
          idempotency_key: string;
          last_error: string | null;
          payload: NonNullable<Json>;
          processed_at: string | null;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          aggregate_id: string;
          aggregate_type: string;
          attempts?: number;
          available_at?: string;
          created_at?: string;
          db_status?: string;
          division_id?: string | null;
          event_type: string;
          external_status?: string;
          id?: string;
          idempotency_key: string;
          last_error?: string | null;
          payload?: NonNullable<Json>;
          processed_at?: string | null;
          trace_id?: string | null;
        };
        Update: {
          aggregate_id?: string;
          aggregate_type?: string;
          attempts?: number;
          available_at?: string;
          created_at?: string;
          db_status?: string;
          division_id?: string | null;
          event_type?: string;
          external_status?: string;
          id?: string;
          idempotency_key?: string;
          last_error?: string | null;
          payload?: NonNullable<Json>;
          processed_at?: string | null;
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "domain_events_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_access_requests: {
        Row: {
          countries: string[];
          created_at: string;
          decided_at: string | null;
          decided_by: string | null;
          decision_reason: string | null;
          division_id: string;
          expected_orders_band: string;
          id: string;
          org_id: string;
          requested_by: string | null;
          status: string;
          store_address: string | null;
          store_platform: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          countries?: string[];
          created_at?: string;
          decided_at?: string | null;
          decided_by?: string | null;
          decision_reason?: string | null;
          division_id?: string;
          expected_orders_band?: string;
          id?: string;
          org_id: string;
          requested_by?: string | null;
          status?: string;
          store_address?: string | null;
          store_platform?: string;
          updated_at?: string;
        };
        Update: {
          countries?: string[];
          created_at?: string;
          decided_at?: string | null;
          decided_by?: string | null;
          decision_reason?: string | null;
          division_id?: string;
          expected_orders_band?: string;
          id?: string;
          org_id?: string;
          requested_by?: string | null;
          status?: string;
          store_address?: string | null;
          store_platform?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_access_requests_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_access_requests_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_case_photos: {
        Row: {
          case_id: string;
          created_at: string;
          id: string;
          org_id: string;
          path: string;
        };
        ComputedFields: never;
        Insert: {
          case_id: string;
          created_at?: string;
          id?: string;
          org_id: string;
          path: string;
        };
        Update: {
          case_id?: string;
          created_at?: string;
          id?: string;
          org_id?: string;
          path?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_case_photos_case_id_fkey";
            columns: ["case_id"];
            isOneToOne: false;
            referencedRelation: "dropship_cases";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_case_photos_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_cases: {
        Row: {
          carrier_claim_ref: string | null;
          code: string;
          created_at: string;
          credit_document_id: string | null;
          decided_at: string | null;
          description: string;
          finance_approval_id: string | null;
          history: NonNullable<Json>;
          id: string;
          kind: string;
          merchant_choice: string | null;
          org_id: string;
          outcome: string | null;
          outcome_message: string | null;
          refund_cents: number | null;
          refund_destination: string | null;
          refund_journal_id: string | null;
          reship_store_order_id: string | null;
          return_reason: string | null;
          return_to: string | null;
          return_tracking: string | null;
          return_units: Json | null;
          status: string;
          store_order_id: string;
          suggested_refund_cents: number | null;
          ticket_id: string | null;
          updated_at: string;
          wh_return_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          carrier_claim_ref?: string | null;
          code?: string;
          created_at?: string;
          credit_document_id?: string | null;
          decided_at?: string | null;
          description: string;
          finance_approval_id?: string | null;
          history?: NonNullable<Json>;
          id?: string;
          kind: string;
          merchant_choice?: string | null;
          org_id: string;
          outcome?: string | null;
          outcome_message?: string | null;
          refund_cents?: number | null;
          refund_destination?: string | null;
          refund_journal_id?: string | null;
          reship_store_order_id?: string | null;
          return_reason?: string | null;
          return_to?: string | null;
          return_tracking?: string | null;
          return_units?: Json | null;
          status?: string;
          store_order_id: string;
          suggested_refund_cents?: number | null;
          ticket_id?: string | null;
          updated_at?: string;
          wh_return_id?: string | null;
        };
        Update: {
          carrier_claim_ref?: string | null;
          code?: string;
          created_at?: string;
          credit_document_id?: string | null;
          decided_at?: string | null;
          description?: string;
          finance_approval_id?: string | null;
          history?: NonNullable<Json>;
          id?: string;
          kind?: string;
          merchant_choice?: string | null;
          org_id?: string;
          outcome?: string | null;
          outcome_message?: string | null;
          refund_cents?: number | null;
          refund_destination?: string | null;
          refund_journal_id?: string | null;
          reship_store_order_id?: string | null;
          return_reason?: string | null;
          return_to?: string | null;
          return_tracking?: string | null;
          return_units?: Json | null;
          status?: string;
          store_order_id?: string;
          suggested_refund_cents?: number | null;
          ticket_id?: string | null;
          updated_at?: string;
          wh_return_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_cases_credit_document_id_fkey";
            columns: ["credit_document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_cases_finance_approval_id_fkey";
            columns: ["finance_approval_id"];
            isOneToOne: false;
            referencedRelation: "finance_approvals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_cases_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_cases_reship_store_order_id_fkey";
            columns: ["reship_store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_cases_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_cases_ticket_id_fkey";
            columns: ["ticket_id"];
            isOneToOne: false;
            referencedRelation: "tickets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_cases_wh_return_id_fkey";
            columns: ["wh_return_id"];
            isOneToOne: false;
            referencedRelation: "wh_returns";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_channel_settings: {
        Row: {
          cancel_on_store_cancel: boolean;
          channel: string;
          org_id: string;
          send_tracking: boolean;
          sync_prices: boolean;
          sync_stock: boolean;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          cancel_on_store_cancel?: boolean;
          channel: string;
          org_id: string;
          send_tracking?: boolean;
          sync_prices?: boolean;
          sync_stock?: boolean;
          updated_at?: string;
        };
        Update: {
          cancel_on_store_cancel?: boolean;
          channel?: string;
          org_id?: string;
          send_tracking?: boolean;
          sync_prices?: boolean;
          sync_stock?: boolean;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_channel_settings_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_channel_tasks: {
        Row: {
          action: string;
          attempts: number;
          channel: string;
          created_at: string;
          detail: NonNullable<Json>;
          done_at: string | null;
          id: string;
          last_error: string | null;
          next_attempt_at: string | null;
          org_id: string;
          status: string;
          store_connection_id: string | null;
          store_order_id: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          attempts?: number;
          channel: string;
          created_at?: string;
          detail?: NonNullable<Json>;
          done_at?: string | null;
          id?: string;
          last_error?: string | null;
          next_attempt_at?: string | null;
          org_id: string;
          status?: string;
          store_connection_id?: string | null;
          store_order_id: string;
        };
        Update: {
          action?: string;
          attempts?: number;
          channel?: string;
          created_at?: string;
          detail?: NonNullable<Json>;
          done_at?: string | null;
          id?: string;
          last_error?: string | null;
          next_attempt_at?: string | null;
          org_id?: string;
          status?: string;
          store_connection_id?: string | null;
          store_order_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_channel_tasks_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_channel_tasks_store_connection_id_fkey";
            columns: ["store_connection_id"];
            isOneToOne: false;
            referencedRelation: "store_connections";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_channel_tasks_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_channel_waitlist: {
        Row: {
          channel: string;
          created_at: string;
          org_id: string;
          requested_name: string | null;
        };
        ComputedFields: never;
        Insert: {
          channel: string;
          created_at?: string;
          org_id: string;
          requested_name?: string | null;
        };
        Update: {
          channel?: string;
          created_at?: string;
          org_id?: string;
          requested_name?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_channel_waitlist_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_csv_imports: {
        Row: {
          created_at: string;
          created_by: string | null;
          created_count: number;
          division_id: string;
          duplicate_count: number;
          errors: NonNullable<Json>;
          failed_count: number;
          file_name: string;
          file_sha: string;
          id: string;
          kind: string;
          orders_count: number;
          org_id: string;
          total_rows: number;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          created_count?: number;
          division_id?: string;
          duplicate_count?: number;
          errors?: NonNullable<Json>;
          failed_count?: number;
          file_name: string;
          file_sha: string;
          id?: string;
          kind?: string;
          orders_count: number;
          org_id: string;
          total_rows: number;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          created_count?: number;
          division_id?: string;
          duplicate_count?: number;
          errors?: NonNullable<Json>;
          failed_count?: number;
          file_name?: string;
          file_sha?: string;
          id?: string;
          kind?: string;
          orders_count?: number;
          org_id?: string;
          total_rows?: number;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_csv_imports_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_csv_imports_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_duty_modes: {
        Row: {
          country: string;
          mode: string;
          org_id: string;
          saved_at: string;
          saved_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          country: string;
          mode: string;
          org_id: string;
          saved_at?: string;
          saved_by?: string | null;
        };
        Update: {
          country?: string;
          mode?: string;
          org_id?: string;
          saved_at?: string;
          saved_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_duty_modes_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_fx_rates: {
        Row: {
          created_at: string;
          currency: string;
          effective_from: string;
          id: string;
          rate_per_usd: number;
          recorded_by: string | null;
          source_name: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          currency: string;
          effective_from?: string;
          id?: string;
          rate_per_usd: number;
          recorded_by?: string | null;
          source_name: string;
        };
        Update: {
          created_at?: string;
          currency?: string;
          effective_from?: string;
          id?: string;
          rate_per_usd?: number;
          recorded_by?: string | null;
          source_name?: string;
        };
        Relationships: [];
      };
      dropship_handoffs: {
        Row: {
          created_at: string;
          from_division_id: string;
          handoff_type: string;
          id: string;
          status: string;
          store_order_id: string;
          store_order_item_id: string | null;
          supplier_product_id: string | null;
          to_division_id: string;
          updated_at: string;
          warehouse_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          from_division_id?: string;
          handoff_type: string;
          id?: string;
          status?: string;
          store_order_id: string;
          store_order_item_id?: string | null;
          supplier_product_id?: string | null;
          to_division_id: string;
          updated_at?: string;
          warehouse_id?: string | null;
        };
        Update: {
          created_at?: string;
          from_division_id?: string;
          handoff_type?: string;
          id?: string;
          status?: string;
          store_order_id?: string;
          store_order_item_id?: string | null;
          supplier_product_id?: string | null;
          to_division_id?: string;
          updated_at?: string;
          warehouse_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_handoffs_from_division_id_fkey";
            columns: ["from_division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_handoffs_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_handoffs_store_order_item_id_fkey";
            columns: ["store_order_item_id"];
            isOneToOne: false;
            referencedRelation: "store_order_items";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_handoffs_supplier_product_id_fkey";
            columns: ["supplier_product_id"];
            isOneToOne: false;
            referencedRelation: "supplier_products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_handoffs_to_division_id_fkey";
            columns: ["to_division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_handoffs_warehouse_fk";
            columns: ["warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      dropship_import_jobs: {
        Row: {
          completed_at: string | null;
          created_at: string;
          created_by: string | null;
          created_count: number;
          created_product_ids: string[];
          division_id: string;
          error_count: number;
          file_name: string | null;
          id: string;
          job_code: string;
          report: NonNullable<Json>;
          saved_rows: number;
          source_type: string;
          status: string;
          total_rows: number;
          unchanged_count: number;
          updated_count: number;
          warning_count: number;
        };
        ComputedFields: never;
        Insert: {
          completed_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          created_count?: number;
          created_product_ids?: string[];
          division_id?: string;
          error_count?: number;
          file_name?: string | null;
          id?: string;
          job_code?: string;
          report?: NonNullable<Json>;
          saved_rows?: number;
          source_type: string;
          status?: string;
          total_rows?: number;
          unchanged_count?: number;
          updated_count?: number;
          warning_count?: number;
        };
        Update: {
          completed_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          created_count?: number;
          created_product_ids?: string[];
          division_id?: string;
          error_count?: number;
          file_name?: string | null;
          id?: string;
          job_code?: string;
          report?: NonNullable<Json>;
          saved_rows?: number;
          source_type?: string;
          status?: string;
          total_rows?: number;
          unchanged_count?: number;
          updated_count?: number;
          warning_count?: number;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_import_jobs_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_import_list: {
        Row: {
          added_by: string | null;
          created_at: string;
          division_id: string;
          id: string;
          org_id: string;
          price_cents: number | null;
          product_id: string;
          service: string | null;
          variant_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          added_by?: string | null;
          created_at?: string;
          division_id?: string;
          id?: string;
          org_id: string;
          price_cents?: number | null;
          product_id: string;
          service?: string | null;
          variant_id?: string | null;
        };
        Update: {
          added_by?: string | null;
          created_at?: string;
          division_id?: string;
          id?: string;
          org_id?: string;
          price_cents?: number | null;
          product_id?: string;
          service?: string | null;
          variant_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_import_list_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_import_list_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_import_list_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "dropship_products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_import_list_variant_id_fkey";
            columns: ["variant_id"];
            isOneToOne: false;
            referencedRelation: "dropship_variants";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_listing_variants: {
        Row: {
          compare_at_minor: number | null;
          include: boolean;
          listing_id: string;
          org_id: string;
          price_minor: number | null;
          saved_at: string;
          store_sku: string | null;
          variant_id: string;
        };
        ComputedFields: never;
        Insert: {
          compare_at_minor?: number | null;
          include?: boolean;
          listing_id: string;
          org_id: string;
          price_minor?: number | null;
          saved_at?: string;
          store_sku?: string | null;
          variant_id: string;
        };
        Update: {
          compare_at_minor?: number | null;
          include?: boolean;
          listing_id?: string;
          org_id?: string;
          price_minor?: number | null;
          saved_at?: string;
          store_sku?: string | null;
          variant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_listing_variants_listing_id_fkey";
            columns: ["listing_id"];
            isOneToOne: false;
            referencedRelation: "dropship_listings";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_listing_variants_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_listing_variants_variant_id_fkey";
            columns: ["variant_id"];
            isOneToOne: false;
            referencedRelation: "dropship_variants";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_listings: {
        Row: {
          collection: string | null;
          created_at: string;
          description: string;
          division_id: string;
          handle: string | null;
          id: string;
          image_urls: string[];
          org_id: string;
          price_mode: string;
          product_id: string;
          product_type: string | null;
          publish_as: string;
          saved_at: string;
          saved_by: string | null;
          seo_description: string | null;
          seo_title: string | null;
          sync_price: boolean;
          sync_stock: boolean;
          tags: string[];
          text_checked_at: string | null;
          title: string;
          vendor: string | null;
        };
        ComputedFields: never;
        Insert: {
          collection?: string | null;
          created_at?: string;
          description?: string;
          division_id?: string;
          handle?: string | null;
          id?: string;
          image_urls?: string[];
          org_id: string;
          price_mode?: string;
          product_id: string;
          product_type?: string | null;
          publish_as?: string;
          saved_at?: string;
          saved_by?: string | null;
          seo_description?: string | null;
          seo_title?: string | null;
          sync_price?: boolean;
          sync_stock?: boolean;
          tags?: string[];
          text_checked_at?: string | null;
          title: string;
          vendor?: string | null;
        };
        Update: {
          collection?: string | null;
          created_at?: string;
          description?: string;
          division_id?: string;
          handle?: string | null;
          id?: string;
          image_urls?: string[];
          org_id?: string;
          price_mode?: string;
          product_id?: string;
          product_type?: string | null;
          publish_as?: string;
          saved_at?: string;
          saved_by?: string | null;
          seo_description?: string | null;
          seo_title?: string | null;
          sync_price?: boolean;
          sync_stock?: boolean;
          tags?: string[];
          text_checked_at?: string | null;
          title?: string;
          vendor?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_listings_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_listings_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_listings_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "dropship_products";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_markets: {
        Row: {
          country: string;
          created_at: string;
          division_id: string;
          locked_by_staff: boolean;
          org_id: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          country: string;
          created_at?: string;
          division_id?: string;
          locked_by_staff?: boolean;
          org_id: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          country?: string;
          created_at?: string;
          division_id?: string;
          locked_by_staff?: boolean;
          org_id?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_markets_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_markets_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_merchant_settings: {
        Row: {
          display_currency: string;
          logo_path: string | null;
          org_id: string;
          returns_policy: string | null;
          show_logo_slip: boolean;
          show_logo_tracking: boolean;
          support_email: string | null;
          time_zone: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          display_currency?: string;
          logo_path?: string | null;
          org_id: string;
          returns_policy?: string | null;
          show_logo_slip?: boolean;
          show_logo_tracking?: boolean;
          support_email?: string | null;
          time_zone?: string;
          updated_at?: string;
        };
        Update: {
          display_currency?: string;
          logo_path?: string | null;
          org_id?: string;
          returns_policy?: string | null;
          show_logo_slip?: boolean;
          show_logo_tracking?: boolean;
          support_email?: string | null;
          time_zone?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_merchant_settings_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: true;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_notification_prefs: {
        Row: {
          email: boolean;
          event: string;
          in_app: boolean;
          org_id: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          email?: boolean;
          event: string;
          in_app?: boolean;
          org_id: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          email?: boolean;
          event?: string;
          in_app?: boolean;
          org_id?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_notification_prefs_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_order_events: {
        Row: {
          amount_cents: number | null;
          body: string | null;
          created_at: string;
          id: string;
          kind: string;
          org_id: string;
          seq: number;
          store_order_id: string;
          title: string;
        };
        ComputedFields: never;
        Insert: {
          amount_cents?: number | null;
          body?: string | null;
          created_at?: string;
          id?: string;
          kind: string;
          org_id: string;
          seq?: never;
          store_order_id: string;
          title: string;
        };
        Update: {
          amount_cents?: number | null;
          body?: string | null;
          created_at?: string;
          id?: string;
          kind?: string;
          org_id?: string;
          seq?: never;
          store_order_id?: string;
          title?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_order_events_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_order_events_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_order_intake: {
        Row: {
          address_issue: string | null;
          address_ok: boolean;
          cancel_message: string | null;
          cancel_state: string | null;
          channel: string;
          charge_journal_id: string | null;
          charged_at: string | null;
          charged_cents: number | null;
          created_at: string;
          credit_document_id: string | null;
          expired_at: string | null;
          hold_code: string | null;
          hold_message: string | null;
          invoice_id: string | null;
          last_charge_error: string | null;
          legal_entity_id: string | null;
          org_id: string;
          other_items_count: number;
          payment_due_at: string | null;
          payment_option: string | null;
          problem_code: string | null;
          problem_detail: Json | null;
          refunded_cents: number;
          risk_level: string;
          store_order_id: string;
          test_order: boolean;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          address_issue?: string | null;
          address_ok?: boolean;
          cancel_message?: string | null;
          cancel_state?: string | null;
          channel: string;
          charge_journal_id?: string | null;
          charged_at?: string | null;
          charged_cents?: number | null;
          created_at?: string;
          credit_document_id?: string | null;
          expired_at?: string | null;
          hold_code?: string | null;
          hold_message?: string | null;
          invoice_id?: string | null;
          last_charge_error?: string | null;
          legal_entity_id?: string | null;
          org_id: string;
          other_items_count?: number;
          payment_due_at?: string | null;
          payment_option?: string | null;
          problem_code?: string | null;
          problem_detail?: Json | null;
          refunded_cents?: number;
          risk_level?: string;
          store_order_id: string;
          test_order?: boolean;
          updated_at?: string;
        };
        Update: {
          address_issue?: string | null;
          address_ok?: boolean;
          cancel_message?: string | null;
          cancel_state?: string | null;
          channel?: string;
          charge_journal_id?: string | null;
          charged_at?: string | null;
          charged_cents?: number | null;
          created_at?: string;
          credit_document_id?: string | null;
          expired_at?: string | null;
          hold_code?: string | null;
          hold_message?: string | null;
          invoice_id?: string | null;
          last_charge_error?: string | null;
          legal_entity_id?: string | null;
          org_id?: string;
          other_items_count?: number;
          payment_due_at?: string | null;
          payment_option?: string | null;
          problem_code?: string | null;
          problem_detail?: Json | null;
          refunded_cents?: number;
          risk_level?: string;
          store_order_id?: string;
          test_order?: boolean;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_order_intake_credit_document_id_fkey";
            columns: ["credit_document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_order_intake_invoice_id_fkey";
            columns: ["invoice_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_order_intake_legal_entity_id_fkey";
            columns: ["legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_order_intake_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_order_intake_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: true;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_order_settings: {
        Row: {
          auto_pay: boolean;
          org_id: string;
          payment_mode: string;
          saved_at: string;
          saved_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          auto_pay?: boolean;
          org_id: string;
          payment_mode?: string;
          saved_at?: string;
          saved_by?: string | null;
        };
        Update: {
          auto_pay?: boolean;
          org_id?: string;
          payment_mode?: string;
          saved_at?: string;
          saved_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_order_settings_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: true;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_packing_settings: {
        Row: {
          branded_sku_id: string | null;
          created_at: string;
          default_method: string;
          default_packaging: string;
          division_id: string;
          fallback_method: string;
          gift_message: boolean;
          insert_card: boolean;
          insert_card_sku_id: string | null;
          insurance: boolean;
          org_id: string;
          packing_slip: string;
          saved_at: string;
          saved_by: string | null;
          signature: boolean;
          sticker: boolean;
          sticker_sku_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          branded_sku_id?: string | null;
          created_at?: string;
          default_method?: string;
          default_packaging?: string;
          division_id?: string;
          fallback_method?: string;
          gift_message?: boolean;
          insert_card?: boolean;
          insert_card_sku_id?: string | null;
          insurance?: boolean;
          org_id: string;
          packing_slip?: string;
          saved_at?: string;
          saved_by?: string | null;
          signature?: boolean;
          sticker?: boolean;
          sticker_sku_id?: string | null;
        };
        Update: {
          branded_sku_id?: string | null;
          created_at?: string;
          default_method?: string;
          default_packaging?: string;
          division_id?: string;
          fallback_method?: string;
          gift_message?: boolean;
          insert_card?: boolean;
          insert_card_sku_id?: string | null;
          insurance?: boolean;
          org_id?: string;
          packing_slip?: string;
          saved_at?: string;
          saved_by?: string | null;
          signature?: boolean;
          sticker?: boolean;
          sticker_sku_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_packing_settings_branded_sku_id_fkey";
            columns: ["branded_sku_id"];
            isOneToOne: false;
            referencedRelation: "wh_client_skus";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_packing_settings_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_packing_settings_insert_card_sku_id_fkey";
            columns: ["insert_card_sku_id"];
            isOneToOne: false;
            referencedRelation: "wh_client_skus";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_packing_settings_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: true;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_packing_settings_sticker_sku_id_fkey";
            columns: ["sticker_sku_id"];
            isOneToOne: false;
            referencedRelation: "wh_client_skus";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_partner_commissions: {
        Row: {
          amount_cents: number;
          base_cents: number;
          charge_id: string | null;
          created_at: string;
          fixed_cents: number | null;
          id: string;
          kind: string;
          org_id: string;
          partner_id: string;
          period_start: string;
          rate_bps: number | null;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          base_cents: number;
          charge_id?: string | null;
          created_at?: string;
          fixed_cents?: number | null;
          id?: string;
          kind: string;
          org_id: string;
          partner_id: string;
          period_start: string;
          rate_bps?: number | null;
          status?: string;
        };
        Update: {
          amount_cents?: number;
          base_cents?: number;
          charge_id?: string | null;
          created_at?: string;
          fixed_cents?: number | null;
          id?: string;
          kind?: string;
          org_id?: string;
          partner_id?: string;
          period_start?: string;
          rate_bps?: number | null;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_partner_commissions_charge_id_fkey";
            columns: ["charge_id"];
            isOneToOne: true;
            referencedRelation: "dropship_plan_charges";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_partner_commissions_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_partner_commissions_partner_id_fkey";
            columns: ["partner_id"];
            isOneToOne: false;
            referencedRelation: "dropship_partners";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_partner_merchants: {
        Row: {
          attached_at: string;
          attached_by: string | null;
          org_id: string;
          partner_id: string;
        };
        ComputedFields: never;
        Insert: {
          attached_at?: string;
          attached_by?: string | null;
          org_id: string;
          partner_id: string;
        };
        Update: {
          attached_at?: string;
          attached_by?: string | null;
          org_id?: string;
          partner_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_partner_merchants_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: true;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_partner_merchants_partner_id_fkey";
            columns: ["partner_id"];
            isOneToOne: false;
            referencedRelation: "dropship_partners";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_partner_orders: {
        Row: {
          cancel_reason: string | null;
          carrier: string | null;
          created_at: string;
          id: string;
          problem_note: string | null;
          ship_by: string | null;
          shipment_id: string | null;
          shipped_at: string | null;
          slip_at: string | null;
          status: string;
          store_order_id: string;
          supplier_id: string;
          tracking_no: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          cancel_reason?: string | null;
          carrier?: string | null;
          created_at?: string;
          id?: string;
          problem_note?: string | null;
          ship_by?: string | null;
          shipment_id?: string | null;
          shipped_at?: string | null;
          slip_at?: string | null;
          status?: string;
          store_order_id: string;
          supplier_id: string;
          tracking_no?: string | null;
          updated_at?: string;
        };
        Update: {
          cancel_reason?: string | null;
          carrier?: string | null;
          created_at?: string;
          id?: string;
          problem_note?: string | null;
          ship_by?: string | null;
          shipment_id?: string | null;
          shipped_at?: string | null;
          slip_at?: string | null;
          status?: string;
          store_order_id?: string;
          supplier_id?: string;
          tracking_no?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_partner_orders_shipment_id_fkey";
            columns: ["shipment_id"];
            isOneToOne: false;
            referencedRelation: "shipments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_partner_orders_shipment_id_fkey";
            columns: ["shipment_id"];
            isOneToOne: false;
            referencedRelation: "warehouse_shipments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_partner_orders_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_partner_orders_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_partner_orders_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_partner_rules: {
        Row: {
          fixed_cents: number | null;
          id: string;
          kind: string;
          months: number;
          partner_id: string | null;
          payout: string;
          rate_bps: number | null;
          set_by: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          fixed_cents?: number | null;
          id?: string;
          kind: string;
          months: number;
          partner_id?: string | null;
          payout?: string;
          rate_bps?: number | null;
          set_by?: string | null;
          updated_at?: string;
        };
        Update: {
          fixed_cents?: number | null;
          id?: string;
          kind?: string;
          months?: number;
          partner_id?: string | null;
          payout?: string;
          rate_bps?: number | null;
          set_by?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_partner_rules_partner_id_fkey";
            columns: ["partner_id"];
            isOneToOne: false;
            referencedRelation: "dropship_partners";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_partners: {
        Row: {
          activated_at: string | null;
          code: string;
          contact_email: string;
          contact_name: string | null;
          created_at: string;
          id: string;
          invited_at: string;
          invited_by: string | null;
          kind: string;
          name: string;
          note: string | null;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          activated_at?: string | null;
          code?: string;
          contact_email: string;
          contact_name?: string | null;
          created_at?: string;
          id?: string;
          invited_at?: string;
          invited_by?: string | null;
          kind?: string;
          name: string;
          note?: string | null;
          status?: string;
        };
        Update: {
          activated_at?: string | null;
          code?: string;
          contact_email?: string;
          contact_name?: string | null;
          created_at?: string;
          id?: string;
          invited_at?: string;
          invited_by?: string | null;
          kind?: string;
          name?: string;
          note?: string | null;
          status?: string;
        };
        Relationships: [];
      };
      dropship_plan_changes: {
        Row: {
          decided_at: string | null;
          decided_by: string | null;
          decision_note: string | null;
          id: string;
          plan_code: string;
          proposal: NonNullable<Json>;
          proposed_at: string;
          proposed_by: string | null;
          reason: string;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          decided_at?: string | null;
          decided_by?: string | null;
          decision_note?: string | null;
          id?: string;
          plan_code: string;
          proposal: NonNullable<Json>;
          proposed_at?: string;
          proposed_by?: string | null;
          reason: string;
          status?: string;
        };
        Update: {
          decided_at?: string | null;
          decided_by?: string | null;
          decision_note?: string | null;
          id?: string;
          plan_code?: string;
          proposal?: NonNullable<Json>;
          proposed_at?: string;
          proposed_by?: string | null;
          reason?: string;
          status?: string;
        };
        Relationships: [];
      };
      dropship_plan_charges: {
        Row: {
          amount_cents: number;
          created_at: string;
          id: string;
          invoice_id: string | null;
          journal_id: string | null;
          legal_entity_id: string | null;
          org_id: string;
          period_end: string;
          period_start: string;
          plan_code: string;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          created_at?: string;
          id?: string;
          invoice_id?: string | null;
          journal_id?: string | null;
          legal_entity_id?: string | null;
          org_id: string;
          period_end: string;
          period_start: string;
          plan_code: string;
        };
        Update: {
          amount_cents?: number;
          created_at?: string;
          id?: string;
          invoice_id?: string | null;
          journal_id?: string | null;
          legal_entity_id?: string | null;
          org_id?: string;
          period_end?: string;
          period_start?: string;
          plan_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_plan_charges_invoice_id_fkey";
            columns: ["invoice_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_plan_charges_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_plan_subscriptions: {
        Row: {
          cancelled_at: string | null;
          channel: string;
          created_at: string;
          current_period_end: string | null;
          current_period_start: string | null;
          grace_ends_at: string | null;
          last_charge_error: string | null;
          orders_limit_month: string | null;
          org_id: string;
          paused_at: string | null;
          plan_approved_at: string | null;
          plan_approved_user: string | null;
          plan_code: string | null;
          status: string;
          trial_days_left_at_stop: number | null;
          trial_ends_at: string | null;
          trial_started_at: string | null;
          trial_used: boolean;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          cancelled_at?: string | null;
          channel?: string;
          created_at?: string;
          current_period_end?: string | null;
          current_period_start?: string | null;
          grace_ends_at?: string | null;
          last_charge_error?: string | null;
          orders_limit_month?: string | null;
          org_id: string;
          paused_at?: string | null;
          plan_approved_at?: string | null;
          plan_approved_user?: string | null;
          plan_code?: string | null;
          status?: string;
          trial_days_left_at_stop?: number | null;
          trial_ends_at?: string | null;
          trial_started_at?: string | null;
          trial_used?: boolean;
          updated_at?: string;
        };
        Update: {
          cancelled_at?: string | null;
          channel?: string;
          created_at?: string;
          current_period_end?: string | null;
          current_period_start?: string | null;
          grace_ends_at?: string | null;
          last_charge_error?: string | null;
          orders_limit_month?: string | null;
          org_id?: string;
          paused_at?: string | null;
          plan_approved_at?: string | null;
          plan_approved_user?: string | null;
          plan_code?: string | null;
          status?: string;
          trial_days_left_at_stop?: number | null;
          trial_ends_at?: string | null;
          trial_started_at?: string | null;
          trial_used?: boolean;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_plan_subscriptions_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: true;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_plan_subscriptions_plan_code_fkey";
            columns: ["plan_code"];
            isOneToOne: false;
            referencedRelation: "dropship_plans";
            referencedColumns: ["code"];
          },
        ];
      };
      dropship_plans: {
        Row: {
          active: boolean;
          code: string;
          created_at: string;
          currency: string;
          description: string | null;
          features: string[];
          live_products_limit: number | null;
          name: string;
          orders_month_limit: number | null;
          price_cents: number | null;
          sort_order: number;
          stores_limit: number | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          code: string;
          created_at?: string;
          currency?: string;
          description?: string | null;
          features?: string[];
          live_products_limit?: number | null;
          name: string;
          orders_month_limit?: number | null;
          price_cents?: number | null;
          sort_order?: number;
          stores_limit?: number | null;
          updated_at?: string;
        };
        Update: {
          active?: boolean;
          code?: string;
          created_at?: string;
          currency?: string;
          description?: string | null;
          features?: string[];
          live_products_limit?: number | null;
          name?: string;
          orders_month_limit?: number | null;
          price_cents?: number | null;
          sort_order?: number;
          stores_limit?: number | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      dropship_price_approvals: {
        Row: {
          created_at: string;
          currency: string | null;
          decided_at: string | null;
          decided_by: string | null;
          fx_rate: number | null;
          id: string;
          new_landed_usd_cents: number | null;
          new_price_minor: number | null;
          new_profit_bp: number | null;
          old_landed_usd_cents: number | null;
          old_price_minor: number | null;
          old_profit_bp: number | null;
          org_id: string;
          product_id: string;
          product_link_id: string | null;
          reason_code: string;
          status: string;
          variant_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          currency?: string | null;
          decided_at?: string | null;
          decided_by?: string | null;
          fx_rate?: number | null;
          id?: string;
          new_landed_usd_cents?: number | null;
          new_price_minor?: number | null;
          new_profit_bp?: number | null;
          old_landed_usd_cents?: number | null;
          old_price_minor?: number | null;
          old_profit_bp?: number | null;
          org_id: string;
          product_id: string;
          product_link_id?: string | null;
          reason_code: string;
          status?: string;
          variant_id?: string | null;
        };
        Update: {
          created_at?: string;
          currency?: string | null;
          decided_at?: string | null;
          decided_by?: string | null;
          fx_rate?: number | null;
          id?: string;
          new_landed_usd_cents?: number | null;
          new_price_minor?: number | null;
          new_profit_bp?: number | null;
          old_landed_usd_cents?: number | null;
          old_price_minor?: number | null;
          old_profit_bp?: number | null;
          org_id?: string;
          product_id?: string;
          product_link_id?: string | null;
          reason_code?: string;
          status?: string;
          variant_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_price_approvals_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_price_approvals_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "dropship_products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_price_approvals_product_link_id_fkey";
            columns: ["product_link_id"];
            isOneToOne: false;
            referencedRelation: "dropship_product_links";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_price_approvals_variant_id_fkey";
            columns: ["variant_id"];
            isOneToOne: false;
            referencedRelation: "dropship_variants";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_price_tiers: {
        Row: {
          created_at: string;
          currency: string;
          id: string;
          min_qty: number;
          product_id: string;
          unit_price_cents: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          currency?: string;
          id?: string;
          min_qty: number;
          product_id: string;
          unit_price_cents: number;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          currency?: string;
          id?: string;
          min_qty?: number;
          product_id?: string;
          unit_price_cents?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_price_tiers_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "dropship_products";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_pricing_rules: {
        Row: {
          alert_low_stock: boolean;
          bands: NonNullable<Json>;
          check_every_hours: number;
          compare_at_bp: number | null;
          created_at: string;
          division_id: string;
          email_alerts: boolean;
          engine_checked_at: string | null;
          fx_threshold_bp: number | null;
          main_market: string | null;
          min_profit_bp: number;
          org_id: string;
          rounding: string;
          saved_at: string;
          saved_by: string | null;
          store_currency: string;
          when_landed_down: string;
          when_landed_up: string;
          when_out_of_stock: string;
        };
        ComputedFields: never;
        Insert: {
          alert_low_stock?: boolean;
          bands?: NonNullable<Json>;
          check_every_hours?: number;
          compare_at_bp?: number | null;
          created_at?: string;
          division_id?: string;
          email_alerts?: boolean;
          engine_checked_at?: string | null;
          fx_threshold_bp?: number | null;
          main_market?: string | null;
          min_profit_bp: number;
          org_id: string;
          rounding?: string;
          saved_at?: string;
          saved_by?: string | null;
          store_currency?: string;
          when_landed_down?: string;
          when_landed_up?: string;
          when_out_of_stock?: string;
        };
        Update: {
          alert_low_stock?: boolean;
          bands?: NonNullable<Json>;
          check_every_hours?: number;
          compare_at_bp?: number | null;
          created_at?: string;
          division_id?: string;
          email_alerts?: boolean;
          engine_checked_at?: string | null;
          fx_threshold_bp?: number | null;
          main_market?: string | null;
          min_profit_bp?: number;
          org_id?: string;
          rounding?: string;
          saved_at?: string;
          saved_by?: string | null;
          store_currency?: string;
          when_landed_down?: string;
          when_landed_up?: string;
          when_out_of_stock?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_pricing_rules_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_pricing_rules_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: true;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_product_documents: {
        Row: {
          created_at: string;
          doc_number: string | null;
          expires_on: string | null;
          id: string;
          issuer: string | null;
          kind: string;
          mime: string;
          product_id: string | null;
          review_note: string | null;
          size_bytes: number;
          status: string;
          storage_path: string;
          supplier_id: string | null;
          title: string;
          uploaded_by: string | null;
          verified_at: string | null;
          verified_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          doc_number?: string | null;
          expires_on?: string | null;
          id?: string;
          issuer?: string | null;
          kind: string;
          mime: string;
          product_id?: string | null;
          review_note?: string | null;
          size_bytes: number;
          status?: string;
          storage_path: string;
          supplier_id?: string | null;
          title: string;
          uploaded_by?: string | null;
          verified_at?: string | null;
          verified_by?: string | null;
        };
        Update: {
          created_at?: string;
          doc_number?: string | null;
          expires_on?: string | null;
          id?: string;
          issuer?: string | null;
          kind?: string;
          mime?: string;
          product_id?: string | null;
          review_note?: string | null;
          size_bytes?: number;
          status?: string;
          storage_path?: string;
          supplier_id?: string | null;
          title?: string;
          uploaded_by?: string | null;
          verified_at?: string | null;
          verified_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_product_documents_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "dropship_products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_product_documents_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_product_documents_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_product_links: {
        Row: {
          created_at: string;
          id: string;
          last_pushed_at: string | null;
          last_synced_at: string | null;
          listing_id: string | null;
          org_id: string;
          product_gid: string;
          product_id: string;
          status: string;
          store_connection_id: string;
          store_status: string;
          sync_message: string | null;
          sync_state: string;
          unlinked_at: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          last_pushed_at?: string | null;
          last_synced_at?: string | null;
          listing_id?: string | null;
          org_id: string;
          product_gid: string;
          product_id: string;
          status?: string;
          store_connection_id: string;
          store_status?: string;
          sync_message?: string | null;
          sync_state?: string;
          unlinked_at?: string | null;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          last_pushed_at?: string | null;
          last_synced_at?: string | null;
          listing_id?: string | null;
          org_id?: string;
          product_gid?: string;
          product_id?: string;
          status?: string;
          store_connection_id?: string;
          store_status?: string;
          sync_message?: string | null;
          sync_state?: string;
          unlinked_at?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_product_links_listing_id_fkey";
            columns: ["listing_id"];
            isOneToOne: false;
            referencedRelation: "dropship_listings";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_product_links_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_product_links_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "dropship_products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_product_links_store_connection_id_fkey";
            columns: ["store_connection_id"];
            isOneToOne: false;
            referencedRelation: "store_connections";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_product_requests: {
        Row: {
          category_label: string | null;
          created_at: string;
          created_dropship_product_id: string | null;
          images: string[];
          monthly_volume_band: string | null;
          org_id: string;
          product_link: string | null;
          quoted_country: string | null;
          quoted_landed_cents: number | null;
          rfq_id: string;
          ship_to_countries: string[];
          updated_at: string;
          wants_brand: boolean;
        };
        ComputedFields: never;
        Insert: {
          category_label?: string | null;
          created_at?: string;
          created_dropship_product_id?: string | null;
          images?: string[];
          monthly_volume_band?: string | null;
          org_id: string;
          product_link?: string | null;
          quoted_country?: string | null;
          quoted_landed_cents?: number | null;
          rfq_id: string;
          ship_to_countries?: string[];
          updated_at?: string;
          wants_brand?: boolean;
        };
        Update: {
          category_label?: string | null;
          created_at?: string;
          created_dropship_product_id?: string | null;
          images?: string[];
          monthly_volume_band?: string | null;
          org_id?: string;
          product_link?: string | null;
          quoted_country?: string | null;
          quoted_landed_cents?: number | null;
          rfq_id?: string;
          ship_to_countries?: string[];
          updated_at?: string;
          wants_brand?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_product_requests_created_dropship_product_id_fkey";
            columns: ["created_dropship_product_id"];
            isOneToOne: false;
            referencedRelation: "dropship_products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_product_requests_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_product_requests_rfq_id_fkey";
            columns: ["rfq_id"];
            isOneToOne: true;
            referencedRelation: "rfqs";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_products: {
        Row: {
          category: string | null;
          created_at: string;
          created_by: string | null;
          description: string | null;
          dimensions_cm: Json | null;
          division_id: string;
          flagged_images: string[];
          fulfilment_type: string;
          has_battery: boolean;
          has_liquid: boolean;
          id: string;
          images: string[];
          import_job_id: string | null;
          is_test: boolean;
          last_variant_seq: number;
          legacy_sku: string | null;
          min_order_qty: number;
          model_no: string;
          needs_review: boolean;
          needs_review_reason: string | null;
          octopus_sku: string | null;
          origin_country: string | null;
          product_price_cents: number | null;
          published_at: string | null;
          published_by: string | null;
          source_type: string;
          sourced_from_rfq_id: string | null;
          specs: NonNullable<Json>;
          status: string;
          stock_qty: number | null;
          stock_status: string;
          supplier_id: string | null;
          supplier_sku: string | null;
          title: string;
          unit_cost_cents: number;
          updated_at: string;
          visible_to_org_id: string | null;
          weight_g: number;
          dropship_product_supplier_eligible: boolean | null;
        };
        ComputedFields: "dropship_product_supplier_eligible";
        Insert: {
          category?: string | null;
          created_at?: string;
          created_by?: string | null;
          description?: string | null;
          dimensions_cm?: Json | null;
          division_id?: string;
          flagged_images?: string[];
          fulfilment_type?: string;
          has_battery?: boolean;
          has_liquid?: boolean;
          id?: string;
          images?: string[];
          import_job_id?: string | null;
          is_test?: boolean;
          last_variant_seq?: number;
          legacy_sku?: string | null;
          min_order_qty?: number;
          model_no: string;
          needs_review?: boolean;
          needs_review_reason?: string | null;
          octopus_sku?: string | null;
          origin_country?: string | null;
          product_price_cents?: number | null;
          published_at?: string | null;
          published_by?: string | null;
          source_type?: string;
          sourced_from_rfq_id?: string | null;
          specs?: NonNullable<Json>;
          status?: string;
          stock_qty?: number | null;
          stock_status?: string;
          supplier_id?: string | null;
          supplier_sku?: string | null;
          title: string;
          unit_cost_cents?: number;
          updated_at?: string;
          visible_to_org_id?: string | null;
          weight_g?: number;
        };
        Update: {
          category?: string | null;
          created_at?: string;
          created_by?: string | null;
          description?: string | null;
          dimensions_cm?: Json | null;
          division_id?: string;
          flagged_images?: string[];
          fulfilment_type?: string;
          has_battery?: boolean;
          has_liquid?: boolean;
          id?: string;
          images?: string[];
          import_job_id?: string | null;
          is_test?: boolean;
          last_variant_seq?: number;
          legacy_sku?: string | null;
          min_order_qty?: number;
          model_no?: string;
          needs_review?: boolean;
          needs_review_reason?: string | null;
          octopus_sku?: string | null;
          origin_country?: string | null;
          product_price_cents?: number | null;
          published_at?: string | null;
          published_by?: string | null;
          source_type?: string;
          sourced_from_rfq_id?: string | null;
          specs?: NonNullable<Json>;
          status?: string;
          stock_qty?: number | null;
          stock_status?: string;
          supplier_id?: string | null;
          supplier_sku?: string | null;
          title?: string;
          unit_cost_cents?: number;
          updated_at?: string;
          visible_to_org_id?: string | null;
          weight_g?: number;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_products_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_products_import_job_id_fkey";
            columns: ["import_job_id"];
            isOneToOne: false;
            referencedRelation: "dropship_import_jobs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_products_sourced_from_rfq_id_fkey";
            columns: ["sourced_from_rfq_id"];
            isOneToOne: false;
            referencedRelation: "rfqs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_products_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_products_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_products_visible_to_org_id_fkey";
            columns: ["visible_to_org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_push_batches: {
        Row: {
          created_at: string;
          id: string;
          kind: string;
          options: NonNullable<Json>;
          org_id: string;
          request_key: string;
          requested_by: string | null;
          store_connection_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          kind?: string;
          options?: NonNullable<Json>;
          org_id: string;
          request_key: string;
          requested_by?: string | null;
          store_connection_id?: string | null;
        };
        Update: {
          created_at?: string;
          id?: string;
          kind?: string;
          options?: NonNullable<Json>;
          org_id?: string;
          request_key?: string;
          requested_by?: string | null;
          store_connection_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_push_batches_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_push_batches_store_connection_id_fkey";
            columns: ["store_connection_id"];
            isOneToOne: false;
            referencedRelation: "store_connections";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_push_jobs: {
        Row: {
          attempts: number;
          batch_id: string;
          created_at: string;
          error_code: string | null;
          error_message: string | null;
          finished_at: string | null;
          id: string;
          kind: string;
          listing_id: string | null;
          locked_at: string | null;
          locked_by: string | null;
          max_attempts: number;
          next_attempt_at: string;
          org_id: string;
          payload: NonNullable<Json>;
          pricing: NonNullable<Json>;
          product_id: string;
          started_at: string | null;
          status: string;
          store_connection_id: string | null;
          updated_at: string;
          ds_job_json: Json | null;
        };
        ComputedFields: "ds_job_json";
        Insert: {
          attempts?: number;
          batch_id: string;
          created_at?: string;
          error_code?: string | null;
          error_message?: string | null;
          finished_at?: string | null;
          id?: string;
          kind?: string;
          listing_id?: string | null;
          locked_at?: string | null;
          locked_by?: string | null;
          max_attempts?: number;
          next_attempt_at?: string;
          org_id: string;
          payload?: NonNullable<Json>;
          pricing?: NonNullable<Json>;
          product_id: string;
          started_at?: string | null;
          status?: string;
          store_connection_id?: string | null;
          updated_at?: string;
        };
        Update: {
          attempts?: number;
          batch_id?: string;
          created_at?: string;
          error_code?: string | null;
          error_message?: string | null;
          finished_at?: string | null;
          id?: string;
          kind?: string;
          listing_id?: string | null;
          locked_at?: string | null;
          locked_by?: string | null;
          max_attempts?: number;
          next_attempt_at?: string;
          org_id?: string;
          payload?: NonNullable<Json>;
          pricing?: NonNullable<Json>;
          product_id?: string;
          started_at?: string | null;
          status?: string;
          store_connection_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_push_jobs_batch_id_fkey";
            columns: ["batch_id"];
            isOneToOne: false;
            referencedRelation: "dropship_push_batches";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_push_jobs_listing_id_fkey";
            columns: ["listing_id"];
            isOneToOne: false;
            referencedRelation: "dropship_listings";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_push_jobs_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_push_jobs_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "dropship_products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_push_jobs_store_connection_id_fkey";
            columns: ["store_connection_id"];
            isOneToOne: false;
            referencedRelation: "store_connections";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_rate_mappings: {
        Row: {
          countries: string[];
          created_at: string;
          id: string;
          method: string | null;
          org_id: string;
          rate_name: string;
          store_connection_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          countries?: string[];
          created_at?: string;
          id?: string;
          method?: string | null;
          org_id: string;
          rate_name: string;
          store_connection_id: string;
          updated_at?: string;
        };
        Update: {
          countries?: string[];
          created_at?: string;
          id?: string;
          method?: string | null;
          org_id?: string;
          rate_name?: string;
          store_connection_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_rate_mappings_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_rate_mappings_store_connection_id_fkey";
            columns: ["store_connection_id"];
            isOneToOne: false;
            referencedRelation: "store_connections";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_rates: {
        Row: {
          active: boolean;
          allows_battery: boolean;
          allows_liquid: boolean;
          country: string;
          days_max: number;
          days_min: number;
          division_id: string;
          duty_pct: number;
          fee_cents: number;
          id: string;
          service: string;
          ship_base_cents: number;
          ship_per_100g_cents: number;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          allows_battery?: boolean;
          allows_liquid?: boolean;
          country: string;
          days_max: number;
          days_min: number;
          division_id: string;
          duty_pct?: number;
          fee_cents: number;
          id?: string;
          service: string;
          ship_base_cents: number;
          ship_per_100g_cents: number;
        };
        Update: {
          active?: boolean;
          allows_battery?: boolean;
          allows_liquid?: boolean;
          country?: string;
          days_max?: number;
          days_min?: number;
          division_id?: string;
          duty_pct?: number;
          fee_cents?: number;
          id?: string;
          service?: string;
          ship_base_cents?: number;
          ship_per_100g_cents?: number;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_rates_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_reweighs: {
        Row: {
          amount_cents: number;
          billed_weight_g: number;
          charge_journal_id: string | null;
          created_at: string;
          credit_document_id: string | null;
          decision: string;
          dispute_answer: string | null;
          dispute_decided_at: string | null;
          dispute_reason: string | null;
          dispute_state: string | null;
          dispute_until: string | null;
          disputed_at: string | null;
          id: string;
          invoice_id: string | null;
          measured_weight_g: number;
          org_id: string;
          photo_path: string | null;
          quoted_weight_g: number;
          refund_cents: number | null;
          refund_journal_id: string | null;
          store_order_id: string;
          tolerance_g: number | null;
          updated_at: string;
          wh_order_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          billed_weight_g: number;
          charge_journal_id?: string | null;
          created_at?: string;
          credit_document_id?: string | null;
          decision: string;
          dispute_answer?: string | null;
          dispute_decided_at?: string | null;
          dispute_reason?: string | null;
          dispute_state?: string | null;
          dispute_until?: string | null;
          disputed_at?: string | null;
          id?: string;
          invoice_id?: string | null;
          measured_weight_g: number;
          org_id: string;
          photo_path?: string | null;
          quoted_weight_g: number;
          refund_cents?: number | null;
          refund_journal_id?: string | null;
          store_order_id: string;
          tolerance_g?: number | null;
          updated_at?: string;
          wh_order_id?: string | null;
        };
        Update: {
          amount_cents?: number;
          billed_weight_g?: number;
          charge_journal_id?: string | null;
          created_at?: string;
          credit_document_id?: string | null;
          decision?: string;
          dispute_answer?: string | null;
          dispute_decided_at?: string | null;
          dispute_reason?: string | null;
          dispute_state?: string | null;
          dispute_until?: string | null;
          disputed_at?: string | null;
          id?: string;
          invoice_id?: string | null;
          measured_weight_g?: number;
          org_id?: string;
          photo_path?: string | null;
          quoted_weight_g?: number;
          refund_cents?: number | null;
          refund_journal_id?: string | null;
          store_order_id?: string;
          tolerance_g?: number | null;
          updated_at?: string;
          wh_order_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_reweighs_credit_document_id_fkey";
            columns: ["credit_document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_reweighs_invoice_id_fkey";
            columns: ["invoice_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_reweighs_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_reweighs_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: true;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_reweighs_wh_order_id_fkey";
            columns: ["wh_order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_routes: {
        Row: {
          carrier: string | null;
          created_at: string;
          destination_country: string;
          division_id: string;
          est_days_max: number;
          est_days_min: number;
          est_duties_cents: number;
          est_shipping_cents: number;
          id: string;
          incoterm: string;
          is_active: boolean;
          landed_price_cents: number;
          product_id: string;
          shipping_method: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          carrier?: string | null;
          created_at?: string;
          destination_country: string;
          division_id?: string;
          est_days_max: number;
          est_days_min: number;
          est_duties_cents?: number;
          est_shipping_cents?: number;
          id?: string;
          incoterm?: string;
          is_active?: boolean;
          landed_price_cents: number;
          product_id: string;
          shipping_method: string;
          updated_at?: string;
        };
        Update: {
          carrier?: string | null;
          created_at?: string;
          destination_country?: string;
          division_id?: string;
          est_days_max?: number;
          est_days_min?: number;
          est_duties_cents?: number;
          est_shipping_cents?: number;
          id?: string;
          incoterm?: string;
          is_active?: boolean;
          landed_price_cents?: number;
          product_id?: string;
          shipping_method?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_routes_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_routes_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "dropship_products";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_seller_profiles: {
        Row: {
          brand_name: string;
          created_at: string;
          customer_message: string | null;
          division_id: string;
          org_id: string;
          return_city: string;
          return_country: string;
          return_line1: string;
          return_line2: string | null;
          return_name: string;
          return_postal_code: string | null;
          return_region: string | null;
          review_note: string | null;
          reviewed_at: string | null;
          reviewed_by: string | null;
          status: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          brand_name: string;
          created_at?: string;
          customer_message?: string | null;
          division_id?: string;
          org_id: string;
          return_city: string;
          return_country: string;
          return_line1: string;
          return_line2?: string | null;
          return_name: string;
          return_postal_code?: string | null;
          return_region?: string | null;
          review_note?: string | null;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          status?: string;
          updated_at?: string;
        };
        Update: {
          brand_name?: string;
          created_at?: string;
          customer_message?: string | null;
          division_id?: string;
          org_id?: string;
          return_city?: string;
          return_country?: string;
          return_line1?: string;
          return_line2?: string | null;
          return_name?: string;
          return_postal_code?: string | null;
          return_region?: string | null;
          review_note?: string | null;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          status?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_seller_profiles_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_seller_profiles_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: true;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_setting_changes: {
        Row: {
          decided_at: string | null;
          decided_by: string | null;
          decision_note: string | null;
          id: string;
          key: string;
          new_value: NonNullable<Json>;
          old_value: Json | null;
          proposed_at: string;
          proposed_by: string | null;
          reason: string | null;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          decided_at?: string | null;
          decided_by?: string | null;
          decision_note?: string | null;
          id?: string;
          key: string;
          new_value: NonNullable<Json>;
          old_value?: Json | null;
          proposed_at?: string;
          proposed_by?: string | null;
          reason?: string | null;
          status?: string;
        };
        Update: {
          decided_at?: string | null;
          decided_by?: string | null;
          decision_note?: string | null;
          id?: string;
          key?: string;
          new_value?: NonNullable<Json>;
          old_value?: Json | null;
          proposed_at?: string;
          proposed_by?: string | null;
          reason?: string | null;
          status?: string;
        };
        Relationships: [];
      };
      dropship_supplier_submissions: {
        Row: {
          checks: NonNullable<Json>;
          created_at: string;
          id: string;
          kind: string;
          payload: NonNullable<Json>;
          product_ids: string[];
          review_note: string | null;
          reviewed_at: string | null;
          reviewed_by: string | null;
          row_count: number | null;
          status: string;
          summary: string;
          supplier_id: string;
          supplier_product_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          checks?: NonNullable<Json>;
          created_at?: string;
          id?: string;
          kind: string;
          payload?: NonNullable<Json>;
          product_ids?: string[];
          review_note?: string | null;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          row_count?: number | null;
          status?: string;
          summary: string;
          supplier_id: string;
          supplier_product_id?: string | null;
          updated_at?: string;
        };
        Update: {
          checks?: NonNullable<Json>;
          created_at?: string;
          id?: string;
          kind?: string;
          payload?: NonNullable<Json>;
          product_ids?: string[];
          review_note?: string | null;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          row_count?: number | null;
          status?: string;
          summary?: string;
          supplier_id?: string;
          supplier_product_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_supplier_submissions_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_supplier_submissions_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_supplier_submissions_supplier_product_id_fkey";
            columns: ["supplier_product_id"];
            isOneToOne: false;
            referencedRelation: "supplier_products";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_sync_log: {
        Row: {
          change_text: string;
          created_at: string;
          id: string;
          kind: string;
          org_id: string;
          product_id: string | null;
          result_text: string;
          store_connection_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          change_text: string;
          created_at?: string;
          id?: string;
          kind: string;
          org_id: string;
          product_id?: string | null;
          result_text: string;
          store_connection_id?: string | null;
        };
        Update: {
          change_text?: string;
          created_at?: string;
          id?: string;
          kind?: string;
          org_id?: string;
          product_id?: string | null;
          result_text?: string;
          store_connection_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_sync_log_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_sync_log_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "dropship_products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_sync_log_store_connection_id_fkey";
            columns: ["store_connection_id"];
            isOneToOne: false;
            referencedRelation: "store_connections";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_team_invites: {
        Row: {
          accepted_at: string | null;
          accepted_user: string | null;
          created_at: string;
          ds_role: string;
          email: string;
          expires_at: string;
          id: string;
          org_id: string;
          sent_by: string | null;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          accepted_at?: string | null;
          accepted_user?: string | null;
          created_at?: string;
          ds_role: string;
          email: string;
          expires_at?: string;
          id?: string;
          org_id: string;
          sent_by?: string | null;
          status?: string;
        };
        Update: {
          accepted_at?: string | null;
          accepted_user?: string | null;
          created_at?: string;
          ds_role?: string;
          email?: string;
          expires_at?: string;
          id?: string;
          org_id?: string;
          sent_by?: string | null;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_team_invites_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_team_roles: {
        Row: {
          ds_role: string;
          org_id: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          ds_role: string;
          org_id: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          ds_role?: string;
          org_id?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_team_roles_org_id_user_id_fkey";
            columns: ["org_id", "user_id"];
            isOneToOne: true;
            referencedRelation: "org_members";
            referencedColumns: ["org_id", "user_id"];
          },
        ];
      };
      dropship_variant_links: {
        Row: {
          compare_at_minor: number | null;
          currency: string | null;
          inventory_item_gid: string | null;
          org_id: string;
          price_minor: number | null;
          product_link_id: string;
          stock_label: string | null;
          stock_synced_at: string | null;
          store_sku: string | null;
          updated_at: string;
          variant_gid: string;
          variant_id: string;
        };
        ComputedFields: never;
        Insert: {
          compare_at_minor?: number | null;
          currency?: string | null;
          inventory_item_gid?: string | null;
          org_id: string;
          price_minor?: number | null;
          product_link_id: string;
          stock_label?: string | null;
          stock_synced_at?: string | null;
          store_sku?: string | null;
          updated_at?: string;
          variant_gid: string;
          variant_id: string;
        };
        Update: {
          compare_at_minor?: number | null;
          currency?: string | null;
          inventory_item_gid?: string | null;
          org_id?: string;
          price_minor?: number | null;
          product_link_id?: string;
          stock_label?: string | null;
          stock_synced_at?: string | null;
          store_sku?: string | null;
          updated_at?: string;
          variant_gid?: string;
          variant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_variant_links_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_variant_links_product_link_id_fkey";
            columns: ["product_link_id"];
            isOneToOne: false;
            referencedRelation: "dropship_product_links";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_variant_links_variant_id_fkey";
            columns: ["variant_id"];
            isOneToOne: false;
            referencedRelation: "dropship_variants";
            referencedColumns: ["id"];
          },
        ];
      };
      dropship_variants: {
        Row: {
          cost_cents: number;
          created_at: string;
          id: string;
          item_id: string;
          legacy_sku: string | null;
          model_no: string;
          octopus_sku: string | null;
          options: NonNullable<Json>;
          price_adjust_cents: number;
          product_id: string;
          sort: number;
          stock_qty: number | null;
          stock_status: string;
          supplier_product_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          cost_cents?: number;
          created_at?: string;
          id?: string;
          item_id: string;
          legacy_sku?: string | null;
          model_no: string;
          octopus_sku?: string | null;
          options?: NonNullable<Json>;
          price_adjust_cents?: number;
          product_id: string;
          sort?: number;
          stock_qty?: number | null;
          stock_status?: string;
          supplier_product_id?: string | null;
          updated_at?: string;
        };
        Update: {
          cost_cents?: number;
          created_at?: string;
          id?: string;
          item_id?: string;
          legacy_sku?: string | null;
          model_no?: string;
          octopus_sku?: string | null;
          options?: NonNullable<Json>;
          price_adjust_cents?: number;
          product_id?: string;
          sort?: number;
          stock_qty?: number | null;
          stock_status?: string;
          supplier_product_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "dropship_variants_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_variants_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "dropship_products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "dropship_variants_supplier_product_id_fkey";
            columns: ["supplier_product_id"];
            isOneToOne: false;
            referencedRelation: "supplier_products";
            referencedColumns: ["id"];
          },
        ];
      };
      ds16_settings_backup: {
        Row: {
          existed: boolean;
          key: string;
          row: Json | null;
          saved_at: string;
        };
        ComputedFields: never;
        Insert: {
          existed: boolean;
          key: string;
          row?: Json | null;
          saved_at?: string;
        };
        Update: {
          existed?: boolean;
          key?: string;
          row?: Json | null;
          saved_at?: string;
        };
        Relationships: [];
      };
      duty_rate_entries: {
        Row: {
          country: string;
          created_at: string;
          de_minimis_applies_to: string;
          de_minimis_cents: number;
          duty_bp: number | null;
          edited_at: string | null;
          edited_by: string | null;
          hs_prefix: string | null;
          id: string;
          source: string | null;
          status: string;
          tax_bp: number | null;
          verified_at: string | null;
          verified_by: string | null;
          version_id: string;
        };
        ComputedFields: never;
        Insert: {
          country: string;
          created_at?: string;
          de_minimis_applies_to?: string;
          de_minimis_cents?: number;
          duty_bp?: number | null;
          edited_at?: string | null;
          edited_by?: string | null;
          hs_prefix?: string | null;
          id?: string;
          source?: string | null;
          status?: string;
          tax_bp?: number | null;
          verified_at?: string | null;
          verified_by?: string | null;
          version_id: string;
        };
        Update: {
          country?: string;
          created_at?: string;
          de_minimis_applies_to?: string;
          de_minimis_cents?: number;
          duty_bp?: number | null;
          edited_at?: string | null;
          edited_by?: string | null;
          hs_prefix?: string | null;
          id?: string;
          source?: string | null;
          status?: string;
          tax_bp?: number | null;
          verified_at?: string | null;
          verified_by?: string | null;
          version_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "duty_rate_entries_version_id_fkey";
            columns: ["version_id"];
            isOneToOne: false;
            referencedRelation: "duty_rate_versions";
            referencedColumns: ["id"];
          },
        ];
      };
      duty_rate_versions: {
        Row: {
          activated_by: string | null;
          created_at: string;
          created_by: string | null;
          effective_from: string | null;
          id: string;
          note: string | null;
          status: string;
          submitted_at: string | null;
          submitted_by: string | null;
          superseded_at: string | null;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          activated_by?: string | null;
          created_at?: string;
          created_by?: string | null;
          effective_from?: string | null;
          id?: string;
          note?: string | null;
          status?: string;
          submitted_at?: string | null;
          submitted_by?: string | null;
          superseded_at?: string | null;
          version: number;
        };
        Update: {
          activated_by?: string | null;
          created_at?: string;
          created_by?: string | null;
          effective_from?: string | null;
          id?: string;
          note?: string | null;
          status?: string;
          submitted_at?: string | null;
          submitted_by?: string | null;
          superseded_at?: string | null;
          version?: number;
        };
        Relationships: [];
      };
      email_deliveries: {
        Row: {
          created_at: string;
          duration_ms: number | null;
          error: string | null;
          event_id: string | null;
          id: string;
          provider: string;
          provider_message_id: string | null;
          recipient_hash: string;
          status: string;
          template: string;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          duration_ms?: number | null;
          error?: string | null;
          event_id?: string | null;
          id?: string;
          provider: string;
          provider_message_id?: string | null;
          recipient_hash: string;
          status: string;
          template: string;
          trace_id?: string | null;
        };
        Update: {
          created_at?: string;
          duration_ms?: number | null;
          error?: string | null;
          event_id?: string | null;
          id?: string;
          provider?: string;
          provider_message_id?: string | null;
          recipient_hash?: string;
          status?: string;
          template?: string;
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "email_deliveries_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: false;
            referencedRelation: "outbox_events";
            referencedColumns: ["id"];
          },
        ];
      };
      email_templates: {
        Row: {
          body: string;
          code: string;
          subject: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          body: string;
          code: string;
          subject: string;
          updated_at?: string;
        };
        Update: {
          body?: string;
          code?: string;
          subject?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      escalations: {
        Row: {
          assigned_to: string | null;
          confidence: number | null;
          excerpt: string | null;
          id: string;
          org_id: string;
          outcome: string | null;
          reason: Database["public"]["Enums"]["escalation_reason"];
          requested_at: string;
          resolved_at: string | null;
          session_id: string;
          sla_due_at: string | null;
          taken_at: string | null;
          taken_by_staff_id: string | null;
          team: string | null;
          ticket_id: string | null;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          assigned_to?: string | null;
          confidence?: number | null;
          excerpt?: string | null;
          id?: string;
          org_id: string;
          outcome?: string | null;
          reason: Database["public"]["Enums"]["escalation_reason"];
          requested_at?: string;
          resolved_at?: string | null;
          session_id: string;
          sla_due_at?: string | null;
          taken_at?: string | null;
          taken_by_staff_id?: string | null;
          team?: string | null;
          ticket_id?: string | null;
          trace_id?: string | null;
        };
        Update: {
          assigned_to?: string | null;
          confidence?: number | null;
          excerpt?: string | null;
          id?: string;
          org_id?: string;
          outcome?: string | null;
          reason?: Database["public"]["Enums"]["escalation_reason"];
          requested_at?: string;
          resolved_at?: string | null;
          session_id?: string;
          sla_due_at?: string | null;
          taken_at?: string | null;
          taken_by_staff_id?: string | null;
          team?: string | null;
          ticket_id?: string | null;
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "escalations_session_id_fkey";
            columns: ["session_id"];
            isOneToOne: false;
            referencedRelation: "assistant_queue_view";
            referencedColumns: ["session_id"];
          },
          {
            foreignKeyName: "escalations_session_id_fkey";
            columns: ["session_id"];
            isOneToOne: false;
            referencedRelation: "assistant_session_mine_view";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "escalations_session_id_fkey";
            columns: ["session_id"];
            isOneToOne: false;
            referencedRelation: "assistant_sessions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "escalations_ticket_id_fkey";
            columns: ["ticket_id"];
            isOneToOne: false;
            referencedRelation: "tickets";
            referencedColumns: ["id"];
          },
        ];
      };
      escrow_hold_approvals: {
        Row: {
          action: string;
          amount_cents: number;
          approved_by: string | null;
          created_at: string;
          decided_at: string | null;
          decision_note: string | null;
          hold_id: string;
          id: string;
          proposed_by: string;
          reason: string;
          refund_destination: string | null;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          amount_cents: number;
          approved_by?: string | null;
          created_at?: string;
          decided_at?: string | null;
          decision_note?: string | null;
          hold_id: string;
          id?: string;
          proposed_by: string;
          reason: string;
          refund_destination?: string | null;
          status?: string;
        };
        Update: {
          action?: string;
          amount_cents?: number;
          approved_by?: string | null;
          created_at?: string;
          decided_at?: string | null;
          decision_note?: string | null;
          hold_id?: string;
          id?: string;
          proposed_by?: string;
          reason?: string;
          refund_destination?: string | null;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "escrow_hold_approvals_hold_id_fkey";
            columns: ["hold_id"];
            isOneToOne: false;
            referencedRelation: "escrow_holds";
            referencedColumns: ["id"];
          },
        ];
      };
      escrow_hold_events: {
        Row: {
          actor_id: string | null;
          amount_cents: number | null;
          body: string | null;
          created_at: string;
          hold_id: string;
          id: string;
          org_id: string;
          step: string;
          title: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          amount_cents?: number | null;
          body?: string | null;
          created_at?: string;
          hold_id: string;
          id?: string;
          org_id: string;
          step: string;
          title: string;
        };
        Update: {
          actor_id?: string | null;
          amount_cents?: number | null;
          body?: string | null;
          created_at?: string;
          hold_id?: string;
          id?: string;
          org_id?: string;
          step?: string;
          title?: string;
        };
        Relationships: [
          {
            foreignKeyName: "escrow_hold_events_hold_id_fkey";
            columns: ["hold_id"];
            isOneToOne: false;
            referencedRelation: "escrow_holds";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "escrow_hold_events_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      escrow_holds: {
        Row: {
          amount_cents: number;
          auto_release_at: string | null;
          auto_release_days: number;
          checkout_id: string | null;
          created_at: string;
          created_by: string | null;
          currency: string;
          delivered_at: string | null;
          dispute_opened_at: string | null;
          dispute_opened_by: string | null;
          dispute_reason: string | null;
          dispute_resolution: string | null;
          dispute_resolved_at: string | null;
          dispute_resolved_by: string | null;
          division_id: string;
          document_id: string | null;
          funding_method: string;
          hold_journal_id: string | null;
          id: string;
          idempotency_key: string;
          invoice_id: string | null;
          legal_entity_id: string;
          milestone_label: string;
          milestones: NonNullable<Json>;
          order_id: string | null;
          org_id: string;
          pool_id: string | null;
          refunded_cents: number;
          release_rule: string;
          released_cents: number;
          service: string;
          status: string;
          store_order_id: string | null;
          target_id: string;
          target_type: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          auto_release_at?: string | null;
          auto_release_days?: number;
          checkout_id?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          delivered_at?: string | null;
          dispute_opened_at?: string | null;
          dispute_opened_by?: string | null;
          dispute_reason?: string | null;
          dispute_resolution?: string | null;
          dispute_resolved_at?: string | null;
          dispute_resolved_by?: string | null;
          division_id: string;
          document_id?: string | null;
          funding_method: string;
          hold_journal_id?: string | null;
          id?: string;
          idempotency_key: string;
          invoice_id?: string | null;
          legal_entity_id?: string;
          milestone_label?: string;
          milestones?: NonNullable<Json>;
          order_id?: string | null;
          org_id: string;
          pool_id?: string | null;
          refunded_cents?: number;
          release_rule?: string;
          released_cents?: number;
          service: string;
          status?: string;
          store_order_id?: string | null;
          target_id: string;
          target_type: string;
          updated_at?: string;
        };
        Update: {
          amount_cents?: number;
          auto_release_at?: string | null;
          auto_release_days?: number;
          checkout_id?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          delivered_at?: string | null;
          dispute_opened_at?: string | null;
          dispute_opened_by?: string | null;
          dispute_reason?: string | null;
          dispute_resolution?: string | null;
          dispute_resolved_at?: string | null;
          dispute_resolved_by?: string | null;
          division_id?: string;
          document_id?: string | null;
          funding_method?: string;
          hold_journal_id?: string | null;
          id?: string;
          idempotency_key?: string;
          invoice_id?: string | null;
          legal_entity_id?: string;
          milestone_label?: string;
          milestones?: NonNullable<Json>;
          order_id?: string | null;
          org_id?: string;
          pool_id?: string | null;
          refunded_cents?: number;
          release_rule?: string;
          released_cents?: number;
          service?: string;
          status?: string;
          store_order_id?: string | null;
          target_id?: string;
          target_type?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "escrow_holds_checkout_id_fkey";
            columns: ["checkout_id"];
            isOneToOne: false;
            referencedRelation: "payment_checkouts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "escrow_holds_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "escrow_holds_document_id_fkey";
            columns: ["document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "escrow_holds_hold_journal_id_fkey";
            columns: ["hold_journal_id"];
            isOneToOne: false;
            referencedRelation: "journals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "escrow_holds_invoice_id_fkey";
            columns: ["invoice_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "escrow_holds_legal_entity_id_fkey";
            columns: ["legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "escrow_holds_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "order_factory";
            referencedColumns: ["order_id"];
          },
          {
            foreignKeyName: "escrow_holds_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "escrow_holds_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "escrow_holds_pool_id_fkey";
            columns: ["pool_id"];
            isOneToOne: false;
            referencedRelation: "pools";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "escrow_holds_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
        ];
      };
      fee_versions: {
        Row: {
          approved_by: string | null;
          branded_packaging_cents: number | null;
          created_at: string;
          dispute_window_days: number | null;
          division_id: string;
          effective_from: string | null;
          id: string;
          insurance_bp: number;
          note: string | null;
          packaging_cents: number;
          pick_pack_extra_cents: number;
          pick_pack_first_cents: number;
          proposed_by: string;
          return_handling_cents: number;
          status: string;
          storage_per_cbm_day_cents: number;
          superseded_at: string | null;
          version: number;
          weigh_tolerance_g: number | null;
          weigh_tolerance_pct: number | null;
        };
        ComputedFields: never;
        Insert: {
          approved_by?: string | null;
          branded_packaging_cents?: number | null;
          created_at?: string;
          dispute_window_days?: number | null;
          division_id?: string;
          effective_from?: string | null;
          id?: string;
          insurance_bp?: number;
          note?: string | null;
          packaging_cents?: number;
          pick_pack_extra_cents: number;
          pick_pack_first_cents: number;
          proposed_by: string;
          return_handling_cents?: number;
          status?: string;
          storage_per_cbm_day_cents?: number;
          superseded_at?: string | null;
          version: number;
          weigh_tolerance_g?: number | null;
          weigh_tolerance_pct?: number | null;
        };
        Update: {
          approved_by?: string | null;
          branded_packaging_cents?: number | null;
          created_at?: string;
          dispute_window_days?: number | null;
          division_id?: string;
          effective_from?: string | null;
          id?: string;
          insurance_bp?: number;
          note?: string | null;
          packaging_cents?: number;
          pick_pack_extra_cents?: number;
          pick_pack_first_cents?: number;
          proposed_by?: string;
          return_handling_cents?: number;
          status?: string;
          storage_per_cbm_day_cents?: number;
          superseded_at?: string | null;
          version?: number;
          weigh_tolerance_g?: number | null;
          weigh_tolerance_pct?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "fee_versions_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
        ];
      };
      finance_approvals: {
        Row: {
          amount_cents: number;
          approved_by: string | null;
          created_at: string;
          currency: string;
          decided_at: string | null;
          executed_journal_id: string | null;
          id: string;
          kind: string;
          order_id: string | null;
          org_id: string | null;
          reason: string;
          requested_by: string;
          status: Database["public"]["Enums"]["approval_status"];
          supplier_id: string | null;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          approved_by?: string | null;
          created_at?: string;
          currency?: string;
          decided_at?: string | null;
          executed_journal_id?: string | null;
          id?: string;
          kind: string;
          order_id?: string | null;
          org_id?: string | null;
          reason: string;
          requested_by: string;
          status?: Database["public"]["Enums"]["approval_status"];
          supplier_id?: string | null;
          trace_id?: string | null;
        };
        Update: {
          amount_cents?: number;
          approved_by?: string | null;
          created_at?: string;
          currency?: string;
          decided_at?: string | null;
          executed_journal_id?: string | null;
          id?: string;
          kind?: string;
          order_id?: string | null;
          org_id?: string | null;
          reason?: string;
          requested_by?: string;
          status?: Database["public"]["Enums"]["approval_status"];
          supplier_id?: string | null;
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "finance_approvals_executed_journal_id_fkey";
            columns: ["executed_journal_id"];
            isOneToOne: false;
            referencedRelation: "journals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "finance_approvals_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "order_factory";
            referencedColumns: ["order_id"];
          },
          {
            foreignKeyName: "finance_approvals_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "finance_approvals_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "finance_approvals_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "finance_approvals_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      freed_supplier_codes: {
        Row: {
          code: string;
          freed_at: string;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          freed_at?: string;
        };
        Update: {
          code?: string;
          freed_at?: string;
        };
        Relationships: [];
      };
      fx_rates: {
        Row: {
          base: string;
          created_at: string;
          effective_from: string;
          id: string;
          note: string | null;
          quote: string;
          rate: number;
          set_by: string | null;
          source: string;
        };
        ComputedFields: never;
        Insert: {
          base?: string;
          created_at?: string;
          effective_from?: string;
          id?: string;
          note?: string | null;
          quote?: string;
          rate: number;
          set_by?: string | null;
          source?: string;
        };
        Update: {
          base?: string;
          created_at?: string;
          effective_from?: string;
          id?: string;
          note?: string | null;
          quote?: string;
          rate?: number;
          set_by?: string | null;
          source?: string;
        };
        Relationships: [];
      };
      home_banners: {
        Row: {
          active: boolean;
          body: string | null;
          created_at: string;
          cta_href: string | null;
          cta_label: string | null;
          cta2_href: string | null;
          cta2_label: string | null;
          ends_at: string | null;
          eyebrow: string | null;
          id: string;
          image_url: string | null;
          position: string;
          show_open_project: boolean;
          sort: number;
          starts_at: string | null;
          theme: string;
          ticks: string[];
          title: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          body?: string | null;
          created_at?: string;
          cta_href?: string | null;
          cta_label?: string | null;
          cta2_href?: string | null;
          cta2_label?: string | null;
          ends_at?: string | null;
          eyebrow?: string | null;
          id?: string;
          image_url?: string | null;
          position?: string;
          show_open_project?: boolean;
          sort?: number;
          starts_at?: string | null;
          theme?: string;
          ticks?: string[];
          title: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          active?: boolean;
          body?: string | null;
          created_at?: string;
          cta_href?: string | null;
          cta_label?: string | null;
          cta2_href?: string | null;
          cta2_label?: string | null;
          ends_at?: string | null;
          eyebrow?: string | null;
          id?: string;
          image_url?: string | null;
          position?: string;
          show_open_project?: boolean;
          sort?: number;
          starts_at?: string | null;
          theme?: string;
          ticks?: string[];
          title?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      hs_backfill_proposals: {
        Row: {
          confidence: number | null;
          created_at: string;
          heading: string | null;
          hs_product_type_id: string | null;
          note: string | null;
          product_id: string;
          source: string | null;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          confidence?: number | null;
          created_at?: string;
          heading?: string | null;
          hs_product_type_id?: string | null;
          note?: string | null;
          product_id: string;
          source?: string | null;
          status: string;
        };
        Update: {
          confidence?: number | null;
          created_at?: string;
          heading?: string | null;
          hs_product_type_id?: string | null;
          note?: string | null;
          product_id?: string;
          source?: string | null;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "hs_backfill_proposals_hs_product_type_id_fkey";
            columns: ["hs_product_type_id"];
            isOneToOne: false;
            referencedRelation: "hs_product_types";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "hs_backfill_proposals_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: true;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "hs_backfill_proposals_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: true;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      hs_product_types: {
        Row: {
          confidence: number | null;
          confirmed: boolean;
          confirmed_at: string | null;
          confirmed_by: string | null;
          created_at: string;
          heading: string | null;
          id: string;
          keywords: string[];
          name: string;
          reason: string | null;
          source: string;
          type_key: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          confidence?: number | null;
          confirmed?: boolean;
          confirmed_at?: string | null;
          confirmed_by?: string | null;
          created_at?: string;
          heading?: string | null;
          id?: string;
          keywords?: string[];
          name: string;
          reason?: string | null;
          source?: string;
          type_key: string;
          updated_at?: string;
        };
        Update: {
          confidence?: number | null;
          confirmed?: boolean;
          confirmed_at?: string | null;
          confirmed_by?: string | null;
          created_at?: string;
          heading?: string | null;
          id?: string;
          keywords?: string[];
          name?: string;
          reason?: string | null;
          source?: string;
          type_key?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      idempotency_hits: {
        Row: {
          created_at: string;
          detail: NonNullable<Json>;
          id: number;
          key: string;
          original_trace_id: string | null;
          scope: string;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          detail?: NonNullable<Json>;
          id?: never;
          key: string;
          original_trace_id?: string | null;
          scope: string;
          trace_id?: string | null;
        };
        Update: {
          created_at?: string;
          detail?: NonNullable<Json>;
          id?: never;
          key?: string;
          original_trace_id?: string | null;
          scope?: string;
          trace_id?: string | null;
        };
        Relationships: [];
      };
      idempotency_keys: {
        Row: {
          created_at: string;
          key: string;
          response: Json | null;
          scope: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          key: string;
          response?: Json | null;
          scope?: string | null;
        };
        Update: {
          created_at?: string;
          key?: string;
          response?: Json | null;
          scope?: string | null;
        };
        Relationships: [];
      };
      import_jobs: {
        Row: {
          cost_confirmed_at: string | null;
          cost_confirmed_by: string | null;
          cost_flagged_rows: number;
          created_at: string;
          created_by: string | null;
          error_rows: number | null;
          file_name: string | null;
          id: string;
          status: string;
          submit_report: Json | null;
          submitted_at: string | null;
          supplier_id: string | null;
          total_rows: number | null;
          unchanged_rows: number;
          valid_rows: number | null;
          zip_path: string | null;
          zip_unreferenced: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          cost_confirmed_at?: string | null;
          cost_confirmed_by?: string | null;
          cost_flagged_rows?: number;
          created_at?: string;
          created_by?: string | null;
          error_rows?: number | null;
          file_name?: string | null;
          id?: string;
          status?: string;
          submit_report?: Json | null;
          submitted_at?: string | null;
          supplier_id?: string | null;
          total_rows?: number | null;
          unchanged_rows?: number;
          valid_rows?: number | null;
          zip_path?: string | null;
          zip_unreferenced?: NonNullable<Json>;
        };
        Update: {
          cost_confirmed_at?: string | null;
          cost_confirmed_by?: string | null;
          cost_flagged_rows?: number;
          created_at?: string;
          created_by?: string | null;
          error_rows?: number | null;
          file_name?: string | null;
          id?: string;
          status?: string;
          submit_report?: Json | null;
          submitted_at?: string | null;
          supplier_id?: string | null;
          total_rows?: number | null;
          unchanged_rows?: number;
          valid_rows?: number | null;
          zip_path?: string | null;
          zip_unreferenced?: NonNullable<Json>;
        };
        Relationships: [
          {
            foreignKeyName: "import_jobs_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "import_jobs_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      import_review_items: {
        Row: {
          created_at: string;
          decided_at: string | null;
          decided_by: string | null;
          decision_note: string | null;
          evidence: string | null;
          external_id: string;
          id: string;
          issue: string;
          kind: string;
          product_id: string | null;
          run_id: string | null;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          decided_at?: string | null;
          decided_by?: string | null;
          decision_note?: string | null;
          evidence?: string | null;
          external_id: string;
          id?: string;
          issue: string;
          kind?: string;
          product_id?: string | null;
          run_id?: string | null;
          status?: string;
        };
        Update: {
          created_at?: string;
          decided_at?: string | null;
          decided_by?: string | null;
          decision_note?: string | null;
          evidence?: string | null;
          external_id?: string;
          id?: string;
          issue?: string;
          kind?: string;
          product_id?: string | null;
          run_id?: string | null;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "import_review_items_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "import_review_items_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "import_review_items_run_id_fkey";
            columns: ["run_id"];
            isOneToOne: false;
            referencedRelation: "import_runs";
            referencedColumns: ["id"];
          },
        ];
      };
      import_rows: {
        Row: {
          data: NonNullable<Json>;
          errors: Json | null;
          id: string;
          job_id: string | null;
          product_id: string | null;
          row_no: number;
          submit_error: string | null;
          warnings: Json | null;
        };
        ComputedFields: never;
        Insert: {
          data: NonNullable<Json>;
          errors?: Json | null;
          id?: string;
          job_id?: string | null;
          product_id?: string | null;
          row_no: number;
          submit_error?: string | null;
          warnings?: Json | null;
        };
        Update: {
          data?: NonNullable<Json>;
          errors?: Json | null;
          id?: string;
          job_id?: string | null;
          product_id?: string | null;
          row_no?: number;
          submit_error?: string | null;
          warnings?: Json | null;
        };
        Relationships: [
          {
            foreignKeyName: "import_rows_job_id_fkey";
            columns: ["job_id"];
            isOneToOne: false;
            referencedRelation: "import_jobs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "import_rows_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "import_rows_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      import_runs: {
        Row: {
          committed_at: string | null;
          created_at: string;
          created_by: string | null;
          diff: NonNullable<Json>;
          error: string | null;
          id: string;
          name: string;
          report: Json | null;
          source: NonNullable<Json>;
          staging: NonNullable<Json>;
          status: string;
          submit_report: Json | null;
          submitted_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          committed_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          diff?: NonNullable<Json>;
          error?: string | null;
          id?: string;
          name: string;
          report?: Json | null;
          source?: NonNullable<Json>;
          staging: NonNullable<Json>;
          status?: string;
          submit_report?: Json | null;
          submitted_at?: string | null;
        };
        Update: {
          committed_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          diff?: NonNullable<Json>;
          error?: string | null;
          id?: string;
          name?: string;
          report?: Json | null;
          source?: NonNullable<Json>;
          staging?: NonNullable<Json>;
          status?: string;
          submit_report?: Json | null;
          submitted_at?: string | null;
        };
        Relationships: [];
      };
      integration_logs: {
        Row: {
          created_at: string | null;
          direction: string | null;
          duration_ms: number | null;
          endpoint: string | null;
          event_id: string | null;
          id: number;
          integration_code: string | null;
          request_sha: string | null;
          response_sha: string | null;
          status: number | null;
          summary: string | null;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string | null;
          direction?: string | null;
          duration_ms?: number | null;
          endpoint?: string | null;
          event_id?: string | null;
          id?: number;
          integration_code?: string | null;
          request_sha?: string | null;
          response_sha?: string | null;
          status?: number | null;
          summary?: string | null;
          trace_id?: string | null;
        };
        Update: {
          created_at?: string | null;
          direction?: string | null;
          duration_ms?: number | null;
          endpoint?: string | null;
          event_id?: string | null;
          id?: number;
          integration_code?: string | null;
          request_sha?: string | null;
          response_sha?: string | null;
          status?: number | null;
          summary?: string | null;
          trace_id?: string | null;
        };
        Relationships: [];
      };
      integrations: {
        Row: {
          code: string;
          config: NonNullable<Json>;
          kind: string;
          last_tested_at: string | null;
          mode: string;
          name: string;
          status: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          config?: NonNullable<Json>;
          kind: string;
          last_tested_at?: string | null;
          mode?: string;
          name: string;
          status?: string;
          updated_at?: string;
        };
        Update: {
          code?: string;
          config?: NonNullable<Json>;
          kind?: string;
          last_tested_at?: string | null;
          mode?: string;
          name?: string;
          status?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      internal_charge_rules: {
        Row: {
          active: boolean;
          charge_kind: string;
          created_at: string;
          flat_fee_cents: number | null;
          from_division_id: string;
          id: string;
          rate_bp: number | null;
          rule_code: string;
          to_division_id: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          charge_kind: string;
          created_at?: string;
          flat_fee_cents?: number | null;
          from_division_id: string;
          id?: string;
          rate_bp?: number | null;
          rule_code: string;
          to_division_id: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          active?: boolean;
          charge_kind?: string;
          created_at?: string;
          flat_fee_cents?: number | null;
          from_division_id?: string;
          id?: string;
          rate_bp?: number | null;
          rule_code?: string;
          to_division_id?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "internal_charge_rules_from_division_id_fkey";
            columns: ["from_division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "internal_charge_rules_to_division_id_fkey";
            columns: ["to_division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
        ];
      };
      invoice_lines: {
        Row: {
          amount_cents: number;
          created_at: string;
          description: string;
          document_id: string;
          id: string;
          qty: number;
          ref_id: string | null;
          ref_type: string | null;
          service: string | null;
          unit_cents: number;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          created_at?: string;
          description: string;
          document_id: string;
          id?: string;
          qty?: number;
          ref_id?: string | null;
          ref_type?: string | null;
          service?: string | null;
          unit_cents: number;
        };
        Update: {
          amount_cents?: number;
          created_at?: string;
          description?: string;
          document_id?: string;
          id?: string;
          qty?: number;
          ref_id?: string | null;
          ref_type?: string | null;
          service?: string | null;
          unit_cents?: number;
        };
        Relationships: [
          {
            foreignKeyName: "invoice_lines_document_id_fkey";
            columns: ["document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
        ];
      };
      item_master: {
        Row: {
          box_h_cm: number | null;
          box_l_cm: number | null;
          box_w_cm: number | null;
          created_at: string;
          has_battery: boolean;
          has_liquid: boolean;
          has_magnet: boolean;
          has_powder: boolean;
          hs_classify_pending: boolean;
          hs_code: string | null;
          hs_code_confidence: number | null;
          hs_code_note: string | null;
          hs_code_source: string | null;
          hs_code_status: string;
          hs_product_type_id: string | null;
          hs_verified: boolean;
          hs_verified_at: string | null;
          hs_verified_by: string | null;
          id: string;
          is_fragile: boolean;
          needs_data: boolean;
          origin_country: string | null;
          sourcing_product_id: string | null;
          updated_at: string;
          weight_g: number | null;
        };
        ComputedFields: never;
        Insert: {
          box_h_cm?: number | null;
          box_l_cm?: number | null;
          box_w_cm?: number | null;
          created_at?: string;
          has_battery?: boolean;
          has_liquid?: boolean;
          has_magnet?: boolean;
          has_powder?: boolean;
          hs_classify_pending?: boolean;
          hs_code?: string | null;
          hs_code_confidence?: number | null;
          hs_code_note?: string | null;
          hs_code_source?: string | null;
          hs_code_status?: string;
          hs_product_type_id?: string | null;
          hs_verified?: boolean;
          hs_verified_at?: string | null;
          hs_verified_by?: string | null;
          id?: string;
          is_fragile?: boolean;
          needs_data?: boolean;
          origin_country?: string | null;
          sourcing_product_id?: string | null;
          updated_at?: string;
          weight_g?: number | null;
        };
        Update: {
          box_h_cm?: number | null;
          box_l_cm?: number | null;
          box_w_cm?: number | null;
          created_at?: string;
          has_battery?: boolean;
          has_liquid?: boolean;
          has_magnet?: boolean;
          has_powder?: boolean;
          hs_classify_pending?: boolean;
          hs_code?: string | null;
          hs_code_confidence?: number | null;
          hs_code_note?: string | null;
          hs_code_source?: string | null;
          hs_code_status?: string;
          hs_product_type_id?: string | null;
          hs_verified?: boolean;
          hs_verified_at?: string | null;
          hs_verified_by?: string | null;
          id?: string;
          is_fragile?: boolean;
          needs_data?: boolean;
          origin_country?: string | null;
          sourcing_product_id?: string | null;
          updated_at?: string;
          weight_g?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "item_master_hs_product_type_id_fkey";
            columns: ["hs_product_type_id"];
            isOneToOne: false;
            referencedRelation: "hs_product_types";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "item_master_sourcing_product_id_fkey";
            columns: ["sourcing_product_id"];
            isOneToOne: true;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "item_master_sourcing_product_id_fkey";
            columns: ["sourcing_product_id"];
            isOneToOne: true;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      job_runs: {
        Row: {
          consumer: string;
          created_at: string;
          duration_ms: number | null;
          event_id: string;
          outcome: string;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          consumer: string;
          created_at?: string;
          duration_ms?: number | null;
          event_id: string;
          outcome?: string;
          trace_id?: string | null;
        };
        Update: {
          consumer?: string;
          created_at?: string;
          duration_ms?: number | null;
          event_id?: string;
          outcome?: string;
          trace_id?: string | null;
        };
        Relationships: [];
      };
      journals: {
        Row: {
          created_at: string;
          created_by: string | null;
          division_id: string | null;
          id: string;
          idempotency_key: string | null;
          is_seed: boolean;
          memo: string;
          number: string;
          ref_id: string | null;
          ref_type: string | null;
          report_line: string | null;
          stream: string | null;
          trace_id: string | null;
          txid: number | null;
          division_of_journal: string | null;
          journal_may_be_company_wide: boolean | null;
        };
        ComputedFields: "division_of_journal" | "journal_may_be_company_wide";
        Insert: {
          created_at?: string;
          created_by?: string | null;
          division_id?: string | null;
          id?: string;
          idempotency_key?: string | null;
          is_seed?: boolean;
          memo: string;
          number?: string;
          ref_id?: string | null;
          ref_type?: string | null;
          report_line?: never;
          stream?: string | null;
          trace_id?: string | null;
          txid?: number | null;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          division_id?: string | null;
          id?: string;
          idempotency_key?: string | null;
          is_seed?: boolean;
          memo?: string;
          number?: string;
          ref_id?: string | null;
          ref_type?: string | null;
          report_line?: never;
          stream?: string | null;
          trace_id?: string | null;
          txid?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "journals_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
        ];
      };
      kyc_documents: {
        Row: {
          created_at: string;
          doc_type: string;
          file_name: string | null;
          id: string;
          org_id: string;
          storage_path: string;
          submission_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          doc_type: string;
          file_name?: string | null;
          id?: string;
          org_id: string;
          storage_path: string;
          submission_id: string;
        };
        Update: {
          created_at?: string;
          doc_type?: string;
          file_name?: string | null;
          id?: string;
          org_id?: string;
          storage_path?: string;
          submission_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "kyc_documents_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "kyc_documents_submission_id_fkey";
            columns: ["submission_id"];
            isOneToOne: false;
            referencedRelation: "kyc_submissions";
            referencedColumns: ["id"];
          },
        ];
      };
      kyc_submissions: {
        Row: {
          address: string | null;
          company_name: string | null;
          contact_email: string | null;
          contact_name: string | null;
          contact_phone: string | null;
          created_at: string;
          customer_message: string | null;
          id: string;
          internal_note: string | null;
          org_id: string;
          registration_no: string | null;
          reviewed_at: string | null;
          reviewer_id: string | null;
          status: Database["public"]["Enums"]["kyc_status"];
          submitted_at: string | null;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          address?: string | null;
          company_name?: string | null;
          contact_email?: string | null;
          contact_name?: string | null;
          contact_phone?: string | null;
          created_at?: string;
          customer_message?: string | null;
          id?: string;
          internal_note?: string | null;
          org_id: string;
          registration_no?: string | null;
          reviewed_at?: string | null;
          reviewer_id?: string | null;
          status?: Database["public"]["Enums"]["kyc_status"];
          submitted_at?: string | null;
          trace_id?: string | null;
        };
        Update: {
          address?: string | null;
          company_name?: string | null;
          contact_email?: string | null;
          contact_name?: string | null;
          contact_phone?: string | null;
          created_at?: string;
          customer_message?: string | null;
          id?: string;
          internal_note?: string | null;
          org_id?: string;
          registration_no?: string | null;
          reviewed_at?: string | null;
          reviewer_id?: string | null;
          status?: Database["public"]["Enums"]["kyc_status"];
          submitted_at?: string | null;
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "kyc_submissions_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      launch_signups: {
        Row: {
          created_at: string;
          email: string;
          feature: string;
          id: string;
          notified_at: string | null;
          source: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          email: string;
          feature: string;
          id?: string;
          notified_at?: string | null;
          source?: string | null;
        };
        Update: {
          created_at?: string;
          email?: string;
          feature?: string;
          id?: string;
          notified_at?: string | null;
          source?: string | null;
        };
        Relationships: [];
      };
      ledger_accounts: {
        Row: {
          code: string;
          created_at: string;
          currency: string;
          id: string;
          kind: string;
          name: string;
          org_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          created_at?: string;
          currency?: string;
          id?: string;
          kind: string;
          name: string;
          org_id?: string | null;
        };
        Update: {
          code?: string;
          created_at?: string;
          currency?: string;
          id?: string;
          kind?: string;
          name?: string;
          org_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "ledger_accounts_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      ledger_entries: {
        Row: {
          account_id: string;
          created_at: string;
          credit_cents: number;
          currency: string;
          debit_cents: number;
          division_id: string | null;
          id: number;
          is_seed: boolean;
          journal_id: string;
          memo: string | null;
          org_id: string | null;
          trace_id: string | null;
          txid: number | null;
        };
        ComputedFields: never;
        Insert: {
          account_id: string;
          created_at?: string;
          credit_cents?: number;
          currency?: string;
          debit_cents?: number;
          division_id?: string | null;
          id?: number;
          is_seed?: boolean;
          journal_id: string;
          memo?: string | null;
          org_id?: string | null;
          trace_id?: string | null;
          txid?: number | null;
        };
        Update: {
          account_id?: string;
          created_at?: string;
          credit_cents?: number;
          currency?: string;
          debit_cents?: number;
          division_id?: string | null;
          id?: number;
          is_seed?: boolean;
          journal_id?: string;
          memo?: string | null;
          org_id?: string | null;
          trace_id?: string | null;
          txid?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "ledger_entries_account_id_fkey";
            columns: ["account_id"];
            isOneToOne: false;
            referencedRelation: "ledger_accounts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "ledger_entries_account_id_fkey";
            columns: ["account_id"];
            isOneToOne: false;
            referencedRelation: "wallets";
            referencedColumns: ["account_id"];
          },
          {
            foreignKeyName: "ledger_entries_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "ledger_entries_journal_id_fkey";
            columns: ["journal_id"];
            isOneToOne: false;
            referencedRelation: "journals";
            referencedColumns: ["id"];
          },
        ];
      };
      legal_entities: {
        Row: {
          active_from: string;
          address: string | null;
          address_cn: string | null;
          code: string;
          created_at: string;
          default_currency: string;
          governing_law: string | null;
          id: string;
          is_default: boolean;
          legal_name: string;
          legal_name_ar: string | null;
          legal_name_cn: string | null;
          logo_key: string;
          phone: string | null;
          registered_in: string | null;
          registration_no: string | null;
          status: string;
          tax_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          active_from?: string;
          address?: string | null;
          address_cn?: string | null;
          code: string;
          created_at?: string;
          default_currency?: string;
          governing_law?: string | null;
          id?: string;
          is_default?: boolean;
          legal_name: string;
          legal_name_ar?: string | null;
          legal_name_cn?: string | null;
          logo_key?: string;
          phone?: string | null;
          registered_in?: string | null;
          registration_no?: string | null;
          status?: string;
          tax_id?: string | null;
          updated_at?: string;
        };
        Update: {
          active_from?: string;
          address?: string | null;
          address_cn?: string | null;
          code?: string;
          created_at?: string;
          default_currency?: string;
          governing_law?: string | null;
          id?: string;
          is_default?: boolean;
          legal_name?: string;
          legal_name_ar?: string | null;
          legal_name_cn?: string | null;
          logo_key?: string;
          phone?: string | null;
          registered_in?: string | null;
          registration_no?: string | null;
          status?: string;
          tax_id?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      manager_limits: {
        Row: {
          approver_role: string;
          manager_user_id: string;
          max_amount_cents: number;
          min_margin_pct: number;
          set_at: string;
          set_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          approver_role?: string;
          manager_user_id: string;
          max_amount_cents: number;
          min_margin_pct: number;
          set_at?: string;
          set_by?: string | null;
        };
        Update: {
          approver_role?: string;
          manager_user_id?: string;
          max_amount_cents?: number;
          min_margin_pct?: number;
          set_at?: string;
          set_by?: string | null;
        };
        Relationships: [];
      };
      notifications: {
        Row: {
          body: string | null;
          created_at: string;
          dedupe_key: string | null;
          division_id: string | null;
          id: string;
          link: string | null;
          org_id: string | null;
          read_at: string | null;
          service: string | null;
          title: string;
          trace_id: string | null;
          user_id: string | null;
          division_of_notification: string | null;
        };
        ComputedFields: "division_of_notification";
        Insert: {
          body?: string | null;
          created_at?: string;
          dedupe_key?: string | null;
          division_id?: string | null;
          id?: string;
          link?: string | null;
          org_id?: string | null;
          read_at?: string | null;
          service?: string | null;
          title: string;
          trace_id?: string | null;
          user_id?: string | null;
        };
        Update: {
          body?: string | null;
          created_at?: string;
          dedupe_key?: string | null;
          division_id?: string | null;
          id?: string;
          link?: string | null;
          org_id?: string | null;
          read_at?: string | null;
          service?: string | null;
          title?: string;
          trace_id?: string | null;
          user_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "notifications_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      order_events: {
        Row: {
          body: string | null;
          created_at: string;
          created_by: string | null;
          id: string;
          kind: string;
          order_id: string;
          org_id: string;
          title: string;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          body?: string | null;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          kind: string;
          order_id: string;
          org_id: string;
          title: string;
          trace_id?: string | null;
        };
        Update: {
          body?: string | null;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          kind?: string;
          order_id?: string;
          org_id?: string;
          title?: string;
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "order_events_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "order_factory";
            referencedColumns: ["order_id"];
          },
          {
            foreignKeyName: "order_events_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
        ];
      };
      order_inspection_defects: {
        Row: {
          created_at: string;
          division_id: string | null;
          document_id: string | null;
          id: string;
          order_id: string;
          org_id: string;
          raised_at: string;
          raised_by: string | null;
          resolution: string | null;
          resolved_at: string | null;
          resolved_by: string | null;
          status: string;
          summary: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          division_id?: string | null;
          document_id?: string | null;
          id?: string;
          order_id: string;
          org_id: string;
          raised_at?: string;
          raised_by?: string | null;
          resolution?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          status?: string;
          summary: string;
        };
        Update: {
          created_at?: string;
          division_id?: string | null;
          document_id?: string | null;
          id?: string;
          order_id?: string;
          org_id?: string;
          raised_at?: string;
          raised_by?: string | null;
          resolution?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          status?: string;
          summary?: string;
        };
        Relationships: [
          {
            foreignKeyName: "order_inspection_defects_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_inspection_defects_document_id_fkey";
            columns: ["document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_inspection_defects_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "order_factory";
            referencedColumns: ["order_id"];
          },
          {
            foreignKeyName: "order_inspection_defects_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_inspection_defects_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      orders: {
        Row: {
          accepted_as_conforming: boolean;
          accepted_as_conforming_at: string | null;
          accepted_for_payment: boolean;
          accepted_for_payment_at: string | null;
          balance_cleared_at: string | null;
          balance_due_at: string | null;
          claim_hidden_until: string | null;
          claim_visible_until: string | null;
          claim_window_days: number;
          claim_window_ends_at: string | null;
          code: string;
          created_at: string;
          currency: string;
          defect_raised_at: string | null;
          defect_resolution: string | null;
          defect_resolved_at: string | null;
          defect_summary: string | null;
          delivered_at: string | null;
          deposit_cents: number;
          deposit_pct: number;
          division_id: string;
          fx_rate_id: string | null;
          id: string;
          incoterm: string | null;
          inspection_issued_at: string | null;
          inspection_paused_at: string | null;
          inspection_remaining_seconds: number | null;
          inspection_report_doc_id: string | null;
          inspection_status: string;
          inspection_window_days: number;
          inspection_window_ends_at: string | null;
          is_seed: boolean;
          org_id: string;
          paid_cents: number;
          payment_option: string | null;
          pool_id: string | null;
          pool_pledge_id: string | null;
          quantity: number;
          quote_id: string | null;
          rfq_id: string | null;
          shipping_cents: number;
          status: Database["public"]["Enums"]["order_status"];
          subtotal_cents: number | null;
          supplier_id: string | null;
          terms_version_id: string | null;
          title: string;
          total_cents: number;
          trace_id: string | null;
          unit_price_cents: number;
          updated_at: string;
          vat_cents: number;
          vat_label: string | null;
          vat_rate_bp: number;
          division_of_order: string | null;
          order_balance_cleared: boolean | null;
        };
        ComputedFields: "division_of_order" | "order_balance_cleared";
        Insert: {
          accepted_as_conforming?: boolean;
          accepted_as_conforming_at?: string | null;
          accepted_for_payment?: boolean;
          accepted_for_payment_at?: string | null;
          balance_cleared_at?: string | null;
          balance_due_at?: string | null;
          claim_hidden_until?: string | null;
          claim_visible_until?: string | null;
          claim_window_days?: number;
          claim_window_ends_at?: string | null;
          code?: string;
          created_at?: string;
          currency?: string;
          defect_raised_at?: string | null;
          defect_resolution?: string | null;
          defect_resolved_at?: string | null;
          defect_summary?: string | null;
          delivered_at?: string | null;
          deposit_cents: number;
          deposit_pct?: number;
          division_id: string;
          fx_rate_id?: string | null;
          id?: string;
          incoterm?: string | null;
          inspection_issued_at?: string | null;
          inspection_paused_at?: string | null;
          inspection_remaining_seconds?: number | null;
          inspection_report_doc_id?: string | null;
          inspection_status?: string;
          inspection_window_days?: number;
          inspection_window_ends_at?: string | null;
          is_seed?: boolean;
          org_id: string;
          paid_cents?: number;
          payment_option?: string | null;
          pool_id?: string | null;
          pool_pledge_id?: string | null;
          quantity: number;
          quote_id?: string | null;
          rfq_id?: string | null;
          shipping_cents?: number;
          status?: Database["public"]["Enums"]["order_status"];
          subtotal_cents?: number | null;
          supplier_id?: string | null;
          terms_version_id?: string | null;
          title: string;
          total_cents: number;
          trace_id?: string | null;
          unit_price_cents: number;
          updated_at?: string;
          vat_cents?: number;
          vat_label?: string | null;
          vat_rate_bp?: number;
        };
        Update: {
          accepted_as_conforming?: boolean;
          accepted_as_conforming_at?: string | null;
          accepted_for_payment?: boolean;
          accepted_for_payment_at?: string | null;
          balance_cleared_at?: string | null;
          balance_due_at?: string | null;
          claim_hidden_until?: string | null;
          claim_visible_until?: string | null;
          claim_window_days?: number;
          claim_window_ends_at?: string | null;
          code?: string;
          created_at?: string;
          currency?: string;
          defect_raised_at?: string | null;
          defect_resolution?: string | null;
          defect_resolved_at?: string | null;
          defect_summary?: string | null;
          delivered_at?: string | null;
          deposit_cents?: number;
          deposit_pct?: number;
          division_id?: string;
          fx_rate_id?: string | null;
          id?: string;
          incoterm?: string | null;
          inspection_issued_at?: string | null;
          inspection_paused_at?: string | null;
          inspection_remaining_seconds?: number | null;
          inspection_report_doc_id?: string | null;
          inspection_status?: string;
          inspection_window_days?: number;
          inspection_window_ends_at?: string | null;
          is_seed?: boolean;
          org_id?: string;
          paid_cents?: number;
          payment_option?: string | null;
          pool_id?: string | null;
          pool_pledge_id?: string | null;
          quantity?: number;
          quote_id?: string | null;
          rfq_id?: string | null;
          shipping_cents?: number;
          status?: Database["public"]["Enums"]["order_status"];
          subtotal_cents?: number | null;
          supplier_id?: string | null;
          terms_version_id?: string | null;
          title?: string;
          total_cents?: number;
          trace_id?: string | null;
          unit_price_cents?: number;
          updated_at?: string;
          vat_cents?: number;
          vat_label?: string | null;
          vat_rate_bp?: number;
        };
        Relationships: [
          {
            foreignKeyName: "orders_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_fx_rate_id_fkey";
            columns: ["fx_rate_id"];
            isOneToOne: false;
            referencedRelation: "fx_rates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_inspection_report_doc_id_fkey";
            columns: ["inspection_report_doc_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_pool_id_fkey";
            columns: ["pool_id"];
            isOneToOne: false;
            referencedRelation: "pools";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_pool_pledge_id_fkey";
            columns: ["pool_pledge_id"];
            isOneToOne: false;
            referencedRelation: "pool_pledge_mine_view";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_pool_pledge_id_fkey";
            columns: ["pool_pledge_id"];
            isOneToOne: false;
            referencedRelation: "pool_pledges";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_quote_id_fkey";
            columns: ["quote_id"];
            isOneToOne: false;
            referencedRelation: "quote_factory";
            referencedColumns: ["quote_id"];
          },
          {
            foreignKeyName: "orders_quote_id_fkey";
            columns: ["quote_id"];
            isOneToOne: false;
            referencedRelation: "quotes";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_rfq_id_fkey";
            columns: ["rfq_id"];
            isOneToOne: false;
            referencedRelation: "rfqs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_terms_version_id_fkey";
            columns: ["terms_version_id"];
            isOneToOne: false;
            referencedRelation: "terms_versions";
            referencedColumns: ["id"];
          },
        ];
      };
      org_members: {
        Row: {
          created_at: string;
          member_role: string;
          org_id: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          member_role?: string;
          org_id: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          member_role?: string;
          org_id?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "org_members_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      organizations: {
        Row: {
          archived_at: string | null;
          business_type: string | null;
          buyer_code: string | null;
          city: string | null;
          country: string | null;
          created_at: string;
          credit_eligible: boolean;
          id: string;
          is_seed: boolean;
          kyc_status: Database["public"]["Enums"]["kyc_status"];
          name: string;
          registration_no: string | null;
          updated_at: string;
          wallet_reference: string;
          website: string | null;
        };
        ComputedFields: never;
        Insert: {
          archived_at?: string | null;
          business_type?: string | null;
          buyer_code?: string | null;
          city?: string | null;
          country?: string | null;
          created_at?: string;
          credit_eligible?: boolean;
          id?: string;
          is_seed?: boolean;
          kyc_status?: Database["public"]["Enums"]["kyc_status"];
          name: string;
          registration_no?: string | null;
          updated_at?: string;
          wallet_reference?: string;
          website?: string | null;
        };
        Update: {
          archived_at?: string | null;
          business_type?: string | null;
          buyer_code?: string | null;
          city?: string | null;
          country?: string | null;
          created_at?: string;
          credit_eligible?: boolean;
          id?: string;
          is_seed?: boolean;
          kyc_status?: Database["public"]["Enums"]["kyc_status"];
          name?: string;
          registration_no?: string | null;
          updated_at?: string;
          wallet_reference?: string;
          website?: string | null;
        };
        Relationships: [];
      };
      outbox_events: {
        Row: {
          aggregate_id: string | null;
          aggregate_type: string;
          attempts: number;
          available_at: string;
          created_at: string;
          event_type: string;
          id: string;
          last_error: string | null;
          payload: NonNullable<Json>;
          status: string;
          trace_id: string | null;
          txid: number | null;
        };
        ComputedFields: never;
        Insert: {
          aggregate_id?: string | null;
          aggregate_type: string;
          attempts?: number;
          available_at?: string;
          created_at?: string;
          event_type: string;
          id?: string;
          last_error?: string | null;
          payload?: NonNullable<Json>;
          status?: string;
          trace_id?: string | null;
          txid?: number | null;
        };
        Update: {
          aggregate_id?: string | null;
          aggregate_type?: string;
          attempts?: number;
          available_at?: string;
          created_at?: string;
          event_type?: string;
          id?: string;
          last_error?: string | null;
          payload?: NonNullable<Json>;
          status?: string;
          trace_id?: string | null;
          txid?: number | null;
        };
        Relationships: [];
      };
      pages: {
        Row: {
          body: string;
          id: string;
          is_legal: boolean;
          published_at: string | null;
          slug: string;
          status: Database["public"]["Enums"]["content_status"];
          title: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          body?: string;
          id?: string;
          is_legal?: boolean;
          published_at?: string | null;
          slug: string;
          status?: Database["public"]["Enums"]["content_status"];
          title: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          body?: string;
          id?: string;
          is_legal?: boolean;
          published_at?: string | null;
          slug?: string;
          status?: Database["public"]["Enums"]["content_status"];
          title?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      payment_checkouts: {
        Row: {
          base_amount_cents: number;
          created_at: string;
          created_by: string | null;
          currency: string;
          division_id: string | null;
          expires_at: string;
          hold_id: string | null;
          id: string;
          idempotency_key: string;
          journal_id: string | null;
          legal_entity_id: string;
          method_kind: string;
          order_id: string | null;
          org_id: string;
          paid_at: string | null;
          payment_option: string;
          provider: string;
          provider_fee_cents: number;
          provider_payment_id: string | null;
          provider_session_id: string | null;
          save_payment_method: boolean;
          service: string;
          status: string;
          store_order_id: string | null;
          subtotal_cents: number | null;
          surcharge_cents: number;
          target_id: string;
          target_type: string;
          total_amount_cents: number;
          updated_at: string;
          vat_cents: number;
          vat_label: string | null;
          vat_rate_bp: number;
        };
        ComputedFields: never;
        Insert: {
          base_amount_cents: number;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          division_id?: string | null;
          expires_at?: string;
          hold_id?: string | null;
          id?: string;
          idempotency_key: string;
          journal_id?: string | null;
          legal_entity_id?: string;
          method_kind?: string;
          order_id?: string | null;
          org_id: string;
          paid_at?: string | null;
          payment_option: string;
          provider: string;
          provider_fee_cents?: number;
          provider_payment_id?: string | null;
          provider_session_id?: string | null;
          save_payment_method?: boolean;
          service: string;
          status?: string;
          store_order_id?: string | null;
          subtotal_cents?: number | null;
          surcharge_cents?: number;
          target_id: string;
          target_type: string;
          total_amount_cents: number;
          updated_at?: string;
          vat_cents?: number;
          vat_label?: string | null;
          vat_rate_bp?: number;
        };
        Update: {
          base_amount_cents?: number;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          division_id?: string | null;
          expires_at?: string;
          hold_id?: string | null;
          id?: string;
          idempotency_key?: string;
          journal_id?: string | null;
          legal_entity_id?: string;
          method_kind?: string;
          order_id?: string | null;
          org_id?: string;
          paid_at?: string | null;
          payment_option?: string;
          provider?: string;
          provider_fee_cents?: number;
          provider_payment_id?: string | null;
          provider_session_id?: string | null;
          save_payment_method?: boolean;
          service?: string;
          status?: string;
          store_order_id?: string | null;
          subtotal_cents?: number | null;
          surcharge_cents?: number;
          target_id?: string;
          target_type?: string;
          total_amount_cents?: number;
          updated_at?: string;
          vat_cents?: number;
          vat_label?: string | null;
          vat_rate_bp?: number;
        };
        Relationships: [
          {
            foreignKeyName: "payment_checkouts_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payment_checkouts_journal_id_fkey";
            columns: ["journal_id"];
            isOneToOne: false;
            referencedRelation: "journals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payment_checkouts_legal_entity_id_fkey";
            columns: ["legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payment_checkouts_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "order_factory";
            referencedColumns: ["order_id"];
          },
          {
            foreignKeyName: "payment_checkouts_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payment_checkouts_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payment_checkouts_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
        ];
      };
      payment_option_settings: {
        Row: {
          auto_release_days: number | null;
          enabled: boolean;
          max_amount_cents: number | null;
          min_amount_cents: number;
          option: string;
          pay_later_invoice_trigger: string | null;
          release_rule: string | null;
          service: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          auto_release_days?: number | null;
          enabled?: boolean;
          max_amount_cents?: number | null;
          min_amount_cents?: number;
          option: string;
          pay_later_invoice_trigger?: string | null;
          release_rule?: string | null;
          service: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          auto_release_days?: number | null;
          enabled?: boolean;
          max_amount_cents?: number | null;
          min_amount_cents?: number;
          option?: string;
          pay_later_invoice_trigger?: string | null;
          release_rule?: string | null;
          service?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      payment_provider_settings: {
        Row: {
          display_name: string;
          enabled: boolean;
          fee_bp: number;
          fee_fixed_cents: number;
          fee_mode: string;
          legal_entity_id: string;
          methods: string[];
          priority: number;
          provider: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          display_name: string;
          enabled?: boolean;
          fee_bp?: number;
          fee_fixed_cents?: number;
          fee_mode?: string;
          legal_entity_id?: string;
          methods?: string[];
          priority?: number;
          provider: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          display_name?: string;
          enabled?: boolean;
          fee_bp?: number;
          fee_fixed_cents?: number;
          fee_mode?: string;
          legal_entity_id?: string;
          methods?: string[];
          priority?: number;
          provider?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "payment_provider_settings_legal_entity_id_fkey";
            columns: ["legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["id"];
          },
        ];
      };
      payment_reconciliation_alerts: {
        Row: {
          actual_cents: number | null;
          checkout_id: string | null;
          created_at: string;
          currency: string | null;
          detail: string;
          expected_cents: number | null;
          id: string;
          kind: string;
          provider: string;
          provider_payment_id: string | null;
          resolved_at: string | null;
          resolved_by: string | null;
          resolved_note: string | null;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          actual_cents?: number | null;
          checkout_id?: string | null;
          created_at?: string;
          currency?: string | null;
          detail: string;
          expected_cents?: number | null;
          id?: string;
          kind: string;
          provider: string;
          provider_payment_id?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          resolved_note?: string | null;
          status?: string;
        };
        Update: {
          actual_cents?: number | null;
          checkout_id?: string | null;
          created_at?: string;
          currency?: string | null;
          detail?: string;
          expected_cents?: number | null;
          id?: string;
          kind?: string;
          provider?: string;
          provider_payment_id?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          resolved_note?: string | null;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payment_reconciliation_alerts_checkout_id_fkey";
            columns: ["checkout_id"];
            isOneToOne: false;
            referencedRelation: "payment_checkouts";
            referencedColumns: ["id"];
          },
        ];
      };
      payment_settlements: {
        Row: {
          checkout_id: string | null;
          currency: string;
          fee_amount_cents: number;
          gross_amount_cents: number;
          id: string;
          net_amount_cents: number;
          provider: string;
          provider_payment_id: string;
          reconciled: boolean;
          reconciled_at: string | null;
          settled_at: string;
        };
        ComputedFields: never;
        Insert: {
          checkout_id?: string | null;
          currency?: string;
          fee_amount_cents?: number;
          gross_amount_cents: number;
          id?: string;
          net_amount_cents: number;
          provider: string;
          provider_payment_id: string;
          reconciled?: boolean;
          reconciled_at?: string | null;
          settled_at?: string;
        };
        Update: {
          checkout_id?: string | null;
          currency?: string;
          fee_amount_cents?: number;
          gross_amount_cents?: number;
          id?: string;
          net_amount_cents?: number;
          provider?: string;
          provider_payment_id?: string;
          reconciled?: boolean;
          reconciled_at?: string | null;
          settled_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payment_settlements_checkout_id_fkey";
            columns: ["checkout_id"];
            isOneToOne: false;
            referencedRelation: "payment_checkouts";
            referencedColumns: ["id"];
          },
        ];
      };
      payment_webhook_events: {
        Row: {
          amount_cents: number | null;
          checkout_id: string | null;
          currency: string | null;
          event_id: string;
          event_type: string;
          id: string;
          journal_id: string | null;
          payload: NonNullable<Json>;
          processed_at: string;
          provider: string;
        };
        ComputedFields: never;
        Insert: {
          amount_cents?: number | null;
          checkout_id?: string | null;
          currency?: string | null;
          event_id: string;
          event_type: string;
          id?: string;
          journal_id?: string | null;
          payload?: NonNullable<Json>;
          processed_at?: string;
          provider: string;
        };
        Update: {
          amount_cents?: number | null;
          checkout_id?: string | null;
          currency?: string | null;
          event_id?: string;
          event_type?: string;
          id?: string;
          journal_id?: string | null;
          payload?: NonNullable<Json>;
          processed_at?: string;
          provider?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payment_webhook_events_checkout_id_fkey";
            columns: ["checkout_id"];
            isOneToOne: false;
            referencedRelation: "payment_checkouts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payment_webhook_events_journal_id_fkey";
            columns: ["journal_id"];
            isOneToOne: false;
            referencedRelation: "journals";
            referencedColumns: ["id"];
          },
        ];
      };
      payments: {
        Row: {
          amount_cents: number;
          confirmed_at: string | null;
          created_at: string;
          currency: string;
          division_id: string;
          id: string;
          is_seed: boolean;
          legal_entity_id: string;
          matched_by: string | null;
          method: string;
          order_id: string | null;
          org_id: string | null;
          provider_event_id: string | null;
          purpose: string;
          reference: string | null;
          status: Database["public"]["Enums"]["payment_status"];
          trace_id: string | null;
          division_of_payment: string | null;
        };
        ComputedFields: "division_of_payment";
        Insert: {
          amount_cents: number;
          confirmed_at?: string | null;
          created_at?: string;
          currency?: string;
          division_id: string;
          id?: string;
          is_seed?: boolean;
          legal_entity_id?: string;
          matched_by?: string | null;
          method?: string;
          order_id?: string | null;
          org_id?: string | null;
          provider_event_id?: string | null;
          purpose: string;
          reference?: string | null;
          status?: Database["public"]["Enums"]["payment_status"];
          trace_id?: string | null;
        };
        Update: {
          amount_cents?: number;
          confirmed_at?: string | null;
          created_at?: string;
          currency?: string;
          division_id?: string;
          id?: string;
          is_seed?: boolean;
          legal_entity_id?: string;
          matched_by?: string | null;
          method?: string;
          order_id?: string | null;
          org_id?: string | null;
          provider_event_id?: string | null;
          purpose?: string;
          reference?: string | null;
          status?: Database["public"]["Enums"]["payment_status"];
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "payments_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payments_legal_entity_id_fkey";
            columns: ["legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payments_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "order_factory";
            referencedColumns: ["order_id"];
          },
          {
            foreignKeyName: "payments_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payments_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      payouts: {
        Row: {
          amount_cents: number;
          approval_id: string | null;
          created_at: string;
          currency: string;
          id: string;
          reference: string | null;
          status: Database["public"]["Enums"]["payout_status"];
          supplier_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          approval_id?: string | null;
          created_at?: string;
          currency?: string;
          id?: string;
          reference?: string | null;
          status?: Database["public"]["Enums"]["payout_status"];
          supplier_id: string;
        };
        Update: {
          amount_cents?: number;
          approval_id?: string | null;
          created_at?: string;
          currency?: string;
          id?: string;
          reference?: string | null;
          status?: Database["public"]["Enums"]["payout_status"];
          supplier_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payouts_approval_id_fkey";
            columns: ["approval_id"];
            isOneToOne: false;
            referencedRelation: "finance_approvals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payouts_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payouts_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      permission_areas: {
        Row: {
          code: string;
          name: string;
          sort: number;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          name: string;
          sort?: number;
        };
        Update: {
          code?: string;
          name?: string;
          sort?: number;
        };
        Relationships: [];
      };
      pool_alert_signups: {
        Row: {
          created_at: string;
          email: string;
          id: string;
          notified_at: string | null;
          product_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          email: string;
          id?: string;
          notified_at?: string | null;
          product_id?: string | null;
        };
        Update: {
          created_at?: string;
          email?: string;
          id?: string;
          notified_at?: string | null;
          product_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "pool_alert_signups_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "pool_alert_signups_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      pool_events: {
        Row: {
          body: string | null;
          created_at: string;
          id: number;
          kind: string;
          pool_id: string;
          qty: number | null;
          title: string;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          body?: string | null;
          created_at?: string;
          id?: number;
          kind: string;
          pool_id: string;
          qty?: number | null;
          title: string;
          trace_id?: string | null;
        };
        Update: {
          body?: string | null;
          created_at?: string;
          id?: number;
          kind?: string;
          pool_id?: string;
          qty?: number | null;
          title?: string;
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "pool_events_pool_id_fkey";
            columns: ["pool_id"];
            isOneToOne: false;
            referencedRelation: "pools";
            referencedColumns: ["id"];
          },
        ];
      };
      pool_pledges: {
        Row: {
          address_id: string | null;
          balance_minor: number | null;
          buyer_user_id: string | null;
          confirmed_at: string | null;
          currency: string;
          defaulted_at: string | null;
          deposit_minor: number;
          division_id: string;
          id: string;
          is_seed: boolean;
          joined_at: string;
          max_unit_price_minor: number | null;
          order_id: string | null;
          org_id: string;
          paid_at: string | null;
          pay_source: string;
          pool_id: string;
          qty: number;
          reminders_sent: number;
          rollover_next: boolean;
          status: Database["public"]["Enums"]["pledge_status"];
          terms_version_id: string | null;
          trace_id: string | null;
          updated_at: string;
          variant: string | null;
          withdrawn_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          address_id?: string | null;
          balance_minor?: number | null;
          buyer_user_id?: string | null;
          confirmed_at?: string | null;
          currency: string;
          defaulted_at?: string | null;
          deposit_minor?: number;
          division_id: string;
          id?: string;
          is_seed?: boolean;
          joined_at?: string;
          max_unit_price_minor?: number | null;
          order_id?: string | null;
          org_id: string;
          paid_at?: string | null;
          pay_source?: string;
          pool_id: string;
          qty: number;
          reminders_sent?: number;
          rollover_next?: boolean;
          status?: Database["public"]["Enums"]["pledge_status"];
          terms_version_id?: string | null;
          trace_id?: string | null;
          updated_at?: string;
          variant?: string | null;
          withdrawn_at?: string | null;
        };
        Update: {
          address_id?: string | null;
          balance_minor?: number | null;
          buyer_user_id?: string | null;
          confirmed_at?: string | null;
          currency?: string;
          defaulted_at?: string | null;
          deposit_minor?: number;
          division_id?: string;
          id?: string;
          is_seed?: boolean;
          joined_at?: string;
          max_unit_price_minor?: number | null;
          order_id?: string | null;
          org_id?: string;
          paid_at?: string | null;
          pay_source?: string;
          pool_id?: string;
          qty?: number;
          reminders_sent?: number;
          rollover_next?: boolean;
          status?: Database["public"]["Enums"]["pledge_status"];
          terms_version_id?: string | null;
          trace_id?: string | null;
          updated_at?: string;
          variant?: string | null;
          withdrawn_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "pool_pledges_address_id_fkey";
            columns: ["address_id"];
            isOneToOne: false;
            referencedRelation: "addresses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pool_pledges_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pool_pledges_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "order_factory";
            referencedColumns: ["order_id"];
          },
          {
            foreignKeyName: "pool_pledges_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pool_pledges_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pool_pledges_pool_id_fkey";
            columns: ["pool_id"];
            isOneToOne: false;
            referencedRelation: "pools";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pool_pledges_terms_version_id_fkey";
            columns: ["terms_version_id"];
            isOneToOne: false;
            referencedRelation: "terms_versions";
            referencedColumns: ["id"];
          },
        ];
      };
      pools: {
        Row: {
          balance_due_at: string | null;
          closed_at: string | null;
          code: string;
          created_at: string;
          currency: string;
          deadline_at: string;
          deposit_pct: number;
          division_id: string;
          filled_at: string | null;
          filled_qty: number;
          final_price_minor: number | null;
          fx_rate_id: string | null;
          id: string;
          is_seed: boolean;
          max_buyers: number;
          min_pledge: number;
          po_document_id: string | null;
          pool_price_minor: number | null;
          product_id: string;
          qc_included: boolean;
          settled_at: string | null;
          starter_org_id: string | null;
          starter_user_id: string | null;
          status: Database["public"]["Enums"]["pool_status"];
          supplier_id: string;
          target_qty: number;
          terms_version_id: string | null;
          trace_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          balance_due_at?: string | null;
          closed_at?: string | null;
          code?: string;
          created_at?: string;
          currency: string;
          deadline_at: string;
          deposit_pct?: number;
          division_id: string;
          filled_at?: string | null;
          filled_qty?: number;
          final_price_minor?: number | null;
          fx_rate_id?: string | null;
          id?: string;
          is_seed?: boolean;
          max_buyers?: number;
          min_pledge: number;
          po_document_id?: string | null;
          pool_price_minor?: number | null;
          product_id: string;
          qc_included?: boolean;
          settled_at?: string | null;
          starter_org_id?: string | null;
          starter_user_id?: string | null;
          status?: Database["public"]["Enums"]["pool_status"];
          supplier_id: string;
          target_qty: number;
          terms_version_id?: string | null;
          trace_id?: string | null;
          updated_at?: string;
        };
        Update: {
          balance_due_at?: string | null;
          closed_at?: string | null;
          code?: string;
          created_at?: string;
          currency?: string;
          deadline_at?: string;
          deposit_pct?: number;
          division_id?: string;
          filled_at?: string | null;
          filled_qty?: number;
          final_price_minor?: number | null;
          fx_rate_id?: string | null;
          id?: string;
          is_seed?: boolean;
          max_buyers?: number;
          min_pledge?: number;
          po_document_id?: string | null;
          pool_price_minor?: number | null;
          product_id?: string;
          qc_included?: boolean;
          settled_at?: string | null;
          starter_org_id?: string | null;
          starter_user_id?: string | null;
          status?: Database["public"]["Enums"]["pool_status"];
          supplier_id?: string;
          target_qty?: number;
          terms_version_id?: string | null;
          trace_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "pools_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pools_fx_rate_id_fkey";
            columns: ["fx_rate_id"];
            isOneToOne: false;
            referencedRelation: "fx_rates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pools_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "pools_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pools_starter_org_id_fkey";
            columns: ["starter_org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pools_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pools_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pools_terms_version_id_fkey";
            columns: ["terms_version_id"];
            isOneToOne: false;
            referencedRelation: "terms_versions";
            referencedColumns: ["id"];
          },
        ];
      };
      price_tiers: {
        Row: {
          currency: string;
          id: string;
          min_qty: number;
          product_id: string;
          unit_price_cents: number;
        };
        ComputedFields: never;
        Insert: {
          currency?: string;
          id?: string;
          min_qty: number;
          product_id: string;
          unit_price_cents: number;
        };
        Update: {
          currency?: string;
          id?: string;
          min_qty?: number;
          product_id?: string;
          unit_price_cents?: number;
        };
        Relationships: [
          {
            foreignKeyName: "price_tiers_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "price_tiers_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      product_certificates: {
        Row: {
          certificate_id: string;
          product_id: string;
        };
        ComputedFields: never;
        Insert: {
          certificate_id: string;
          product_id: string;
        };
        Update: {
          certificate_id?: string;
          product_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "product_certificates_certificate_id_fkey";
            columns: ["certificate_id"];
            isOneToOne: false;
            referencedRelation: "certificates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "product_certificates_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "product_certificates_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      product_costs: {
        Row: {
          product_id: string;
          supplier_cost_cents: number;
        };
        ComputedFields: never;
        Insert: {
          product_id: string;
          supplier_cost_cents: number;
        };
        Update: {
          product_id?: string;
          supplier_cost_cents?: number;
        };
        Relationships: [
          {
            foreignKeyName: "product_costs_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: true;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "product_costs_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: true;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      product_media: {
        Row: {
          alt: string | null;
          created_at: string;
          id: string;
          kind: string;
          product_id: string;
          sha256: string | null;
          sort: number;
          source_file_name: string | null;
          storage_path: string | null;
          url: string;
        };
        ComputedFields: never;
        Insert: {
          alt?: string | null;
          created_at?: string;
          id?: string;
          kind?: string;
          product_id: string;
          sha256?: string | null;
          sort?: number;
          source_file_name?: string | null;
          storage_path?: string | null;
          url: string;
        };
        Update: {
          alt?: string | null;
          created_at?: string;
          id?: string;
          kind?: string;
          product_id?: string;
          sha256?: string | null;
          sort?: number;
          source_file_name?: string | null;
          storage_path?: string | null;
          url?: string;
        };
        Relationships: [
          {
            foreignKeyName: "product_media_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "product_media_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      product_slug_redirects: {
        Row: {
          created_at: string;
          old_slug: string;
          product_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          old_slug: string;
          product_id: string;
        };
        Update: {
          created_at?: string;
          old_slug?: string;
          product_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "product_slug_redirects_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "product_slug_redirects_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      product_specs: {
        Row: {
          id: string;
          name: string;
          product_id: string;
          sort: number;
          value: string;
        };
        ComputedFields: never;
        Insert: {
          id?: string;
          name: string;
          product_id: string;
          sort?: number;
          value: string;
        };
        Update: {
          id?: string;
          name?: string;
          product_id?: string;
          sort?: number;
          value?: string;
        };
        Relationships: [
          {
            foreignKeyName: "product_specs_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "product_specs_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      product_tags: {
        Row: {
          product_id: string;
          tag_id: string;
        };
        ComputedFields: never;
        Insert: {
          product_id: string;
          tag_id: string;
        };
        Update: {
          product_id?: string;
          tag_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "product_tags_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "product_tags_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "product_tags_tag_id_fkey";
            columns: ["tag_id"];
            isOneToOne: false;
            referencedRelation: "tags";
            referencedColumns: ["id"];
          },
        ];
      };
      product_views: {
        Row: {
          org_id: string | null;
          product_id: string;
          user_id: string;
          viewed_at: string;
          views: number;
        };
        ComputedFields: never;
        Insert: {
          org_id?: string | null;
          product_id: string;
          user_id: string;
          viewed_at?: string;
          views?: number;
        };
        Update: {
          org_id?: string | null;
          product_id?: string;
          user_id?: string;
          viewed_at?: string;
          views?: number;
        };
        Relationships: [
          {
            foreignKeyName: "product_views_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "product_views_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "product_views_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      products: {
        Row: {
          archived_at: string | null;
          archived_by_supplier_from: Database["public"]["Enums"]["product_status"] | null;
          carton_size_mm: string | null;
          category_id: string | null;
          colour_box_mm: string | null;
          created_at: string;
          created_by: string | null;
          currency: string;
          description: string | null;
          division_id: string;
          external_id: string;
          factory_model: string | null;
          featured: boolean;
          gross_weight: string | null;
          hs_classify_pending: boolean;
          hs_code: string | null;
          hs_code_confidence: number | null;
          hs_code_note: string | null;
          hs_code_source: string | null;
          hs_code_status: string;
          hs_product_type_id: string | null;
          id: string;
          image_url: string | null;
          import_notes: string | null;
          incoterm: string | null;
          is_seed: boolean;
          item_id: string;
          lead_time_days: number | null;
          listing_status: string;
          markup_pct: number | null;
          min_price_cents: number | null;
          moderation_hold: boolean;
          moderation_hold_reason: string | null;
          moq: number;
          net_weight: string | null;
          octopus_dropship: boolean;
          origin_country: string | null;
          pool_minimum_pledge: number | null;
          product_size_mm: string | null;
          qty_per_carton: string | null;
          ready_to_ship: boolean;
          rejection_reason: string | null;
          search: unknown;
          sell_price_mode: string;
          selling_points_raw: string | null;
          seo_description: string | null;
          seo_title: string | null;
          size_notes: string | null;
          sku: string | null;
          sku_norm: string | null;
          slug: string;
          specification_raw: string | null;
          status: Database["public"]["Enums"]["product_status"];
          supplier_id: string;
          title: string;
          unit: string;
          updated_at: string;
          min_price_platform: number | null;
        };
        ComputedFields: "min_price_platform";
        Insert: {
          archived_at?: string | null;
          archived_by_supplier_from?: Database["public"]["Enums"]["product_status"] | null;
          carton_size_mm?: string | null;
          category_id?: string | null;
          colour_box_mm?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          description?: string | null;
          division_id: string;
          external_id: string;
          factory_model?: string | null;
          featured?: boolean;
          gross_weight?: string | null;
          hs_classify_pending?: boolean;
          hs_code?: string | null;
          hs_code_confidence?: number | null;
          hs_code_note?: string | null;
          hs_code_source?: string | null;
          hs_code_status?: string;
          hs_product_type_id?: string | null;
          id?: string;
          image_url?: string | null;
          import_notes?: string | null;
          incoterm?: string | null;
          is_seed?: boolean;
          item_id: string;
          lead_time_days?: number | null;
          listing_status?: string;
          markup_pct?: number | null;
          min_price_cents?: number | null;
          moderation_hold?: boolean;
          moderation_hold_reason?: string | null;
          moq?: number;
          net_weight?: string | null;
          octopus_dropship?: boolean;
          origin_country?: string | null;
          pool_minimum_pledge?: number | null;
          product_size_mm?: string | null;
          qty_per_carton?: string | null;
          ready_to_ship?: boolean;
          rejection_reason?: string | null;
          search?: never;
          sell_price_mode?: string;
          selling_points_raw?: string | null;
          seo_description?: string | null;
          seo_title?: string | null;
          size_notes?: string | null;
          sku?: never;
          sku_norm?: never;
          slug: string;
          specification_raw?: string | null;
          status?: Database["public"]["Enums"]["product_status"];
          supplier_id: string;
          title: string;
          unit?: string;
          updated_at?: string;
        };
        Update: {
          archived_at?: string | null;
          archived_by_supplier_from?: Database["public"]["Enums"]["product_status"] | null;
          carton_size_mm?: string | null;
          category_id?: string | null;
          colour_box_mm?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          description?: string | null;
          division_id?: string;
          external_id?: string;
          factory_model?: string | null;
          featured?: boolean;
          gross_weight?: string | null;
          hs_classify_pending?: boolean;
          hs_code?: string | null;
          hs_code_confidence?: number | null;
          hs_code_note?: string | null;
          hs_code_source?: string | null;
          hs_code_status?: string;
          hs_product_type_id?: string | null;
          id?: string;
          image_url?: string | null;
          import_notes?: string | null;
          incoterm?: string | null;
          is_seed?: boolean;
          item_id?: string;
          lead_time_days?: number | null;
          listing_status?: string;
          markup_pct?: number | null;
          min_price_cents?: number | null;
          moderation_hold?: boolean;
          moderation_hold_reason?: string | null;
          moq?: number;
          net_weight?: string | null;
          octopus_dropship?: boolean;
          origin_country?: string | null;
          pool_minimum_pledge?: number | null;
          product_size_mm?: string | null;
          qty_per_carton?: string | null;
          ready_to_ship?: boolean;
          rejection_reason?: string | null;
          search?: never;
          sell_price_mode?: string;
          selling_points_raw?: string | null;
          seo_description?: string | null;
          seo_title?: string | null;
          size_notes?: string | null;
          sku?: never;
          sku_norm?: never;
          slug?: string;
          specification_raw?: string | null;
          status?: Database["public"]["Enums"]["product_status"];
          supplier_id?: string;
          title?: string;
          unit?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "products_category_id_fkey";
            columns: ["category_id"];
            isOneToOne: false;
            referencedRelation: "categories";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "products_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "products_hs_product_type_id_fkey";
            columns: ["hs_product_type_id"];
            isOneToOne: false;
            referencedRelation: "hs_product_types";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "products_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "products_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "products_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      profiles: {
        Row: {
          active: boolean;
          assistant_history_opt_out: boolean;
          avatar_url: string | null;
          country: string | null;
          created_at: string;
          email: string | null;
          full_name: string;
          id: string;
          invited_at: string | null;
          invited_by: string | null;
          last_workspace: string | null;
          office: string | null;
          out_of_office: boolean;
          phone: string | null;
          region: string | null;
          team: string | null;
          title: string | null;
          totp_required: boolean;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          assistant_history_opt_out?: boolean;
          avatar_url?: string | null;
          country?: string | null;
          created_at?: string;
          email?: string | null;
          full_name: string;
          id: string;
          invited_at?: string | null;
          invited_by?: string | null;
          last_workspace?: string | null;
          office?: string | null;
          out_of_office?: boolean;
          phone?: string | null;
          region?: string | null;
          team?: string | null;
          title?: string | null;
          totp_required?: boolean;
          updated_at?: string;
        };
        Update: {
          active?: boolean;
          assistant_history_opt_out?: boolean;
          avatar_url?: string | null;
          country?: string | null;
          created_at?: string;
          email?: string | null;
          full_name?: string;
          id?: string;
          invited_at?: string | null;
          invited_by?: string | null;
          last_workspace?: string | null;
          office?: string | null;
          out_of_office?: boolean;
          phone?: string | null;
          region?: string | null;
          team?: string | null;
          title?: string | null;
          totp_required?: boolean;
          updated_at?: string;
        };
        Relationships: [];
      };
      proforma_invoices: {
        Row: {
          currency: string;
          deposit_cents: number;
          division_id: string;
          fx_rate_id: string | null;
          id: string;
          is_seed: boolean;
          issued_at: string;
          legal_entity_id: string;
          number: string;
          order_id: string;
          org_id: string;
          pool_id: string | null;
          subtotal_cents: number | null;
          total_cents: number;
          trace_id: string | null;
          vat_cents: number;
          vat_label: string | null;
          vat_rate_bp: number;
          division_of_proforma: string | null;
        };
        ComputedFields: "division_of_proforma";
        Insert: {
          currency?: string;
          deposit_cents: number;
          division_id: string;
          fx_rate_id?: string | null;
          id?: string;
          is_seed?: boolean;
          issued_at?: string;
          legal_entity_id?: string;
          number: string;
          order_id: string;
          org_id: string;
          pool_id?: string | null;
          subtotal_cents?: number | null;
          total_cents: number;
          trace_id?: string | null;
          vat_cents?: number;
          vat_label?: string | null;
          vat_rate_bp?: number;
        };
        Update: {
          currency?: string;
          deposit_cents?: number;
          division_id?: string;
          fx_rate_id?: string | null;
          id?: string;
          is_seed?: boolean;
          issued_at?: string;
          legal_entity_id?: string;
          number?: string;
          order_id?: string;
          org_id?: string;
          pool_id?: string | null;
          subtotal_cents?: number | null;
          total_cents?: number;
          trace_id?: string | null;
          vat_cents?: number;
          vat_label?: string | null;
          vat_rate_bp?: number;
        };
        Relationships: [
          {
            foreignKeyName: "proforma_invoices_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "proforma_invoices_fx_rate_id_fkey";
            columns: ["fx_rate_id"];
            isOneToOne: false;
            referencedRelation: "fx_rates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "proforma_invoices_legal_entity_id_fkey";
            columns: ["legal_entity_id"];
            isOneToOne: false;
            referencedRelation: "legal_entities";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "proforma_invoices_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "order_factory";
            referencedColumns: ["order_id"];
          },
          {
            foreignKeyName: "proforma_invoices_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "proforma_invoices_pool_id_fkey";
            columns: ["pool_id"];
            isOneToOne: false;
            referencedRelation: "pools";
            referencedColumns: ["id"];
          },
        ];
      };
      quote_list_items: {
        Row: {
          added_by: string | null;
          created_at: string;
          customisation: string | null;
          id: string;
          notes: string | null;
          org_id: string;
          product_id: string;
          quantity: number;
          saved_for_later: boolean;
          seq: number;
          target_price_minor: number | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          added_by?: string | null;
          created_at?: string;
          customisation?: string | null;
          id?: string;
          notes?: string | null;
          org_id: string;
          product_id: string;
          quantity: number;
          saved_for_later?: boolean;
          seq?: never;
          target_price_minor?: number | null;
          updated_at?: string;
        };
        Update: {
          added_by?: string | null;
          created_at?: string;
          customisation?: string | null;
          id?: string;
          notes?: string | null;
          org_id?: string;
          product_id?: string;
          quantity?: number;
          saved_for_later?: boolean;
          seq?: never;
          target_price_minor?: number | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "quote_list_items_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "quote_list_items_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "quote_list_items_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      quotes: {
        Row: {
          code: string;
          created_at: string;
          created_by: string | null;
          currency: string;
          division_id: string;
          fx_rate_id: string | null;
          id: string;
          incoterm: string;
          is_seed: boolean;
          lead_time_days: number | null;
          moq: number | null;
          notes: string | null;
          quantity: number;
          rfq_id: string;
          sample_price_cents: number | null;
          shipping_cents: number;
          status: Database["public"]["Enums"]["quote_status"];
          supplier_id: string;
          trace_id: string | null;
          unit_price_cents: number;
          valid_until: string;
          division_of_quote: string | null;
        };
        ComputedFields: "division_of_quote";
        Insert: {
          code: string;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          division_id: string;
          fx_rate_id?: string | null;
          id?: string;
          incoterm?: string;
          is_seed?: boolean;
          lead_time_days?: number | null;
          moq?: number | null;
          notes?: string | null;
          quantity: number;
          rfq_id: string;
          sample_price_cents?: number | null;
          shipping_cents?: number;
          status?: Database["public"]["Enums"]["quote_status"];
          supplier_id: string;
          trace_id?: string | null;
          unit_price_cents: number;
          valid_until?: string;
        };
        Update: {
          code?: string;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          division_id?: string;
          fx_rate_id?: string | null;
          id?: string;
          incoterm?: string;
          is_seed?: boolean;
          lead_time_days?: number | null;
          moq?: number | null;
          notes?: string | null;
          quantity?: number;
          rfq_id?: string;
          sample_price_cents?: number | null;
          shipping_cents?: number;
          status?: Database["public"]["Enums"]["quote_status"];
          supplier_id?: string;
          trace_id?: string | null;
          unit_price_cents?: number;
          valid_until?: string;
        };
        Relationships: [
          {
            foreignKeyName: "quotes_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "quotes_fx_rate_id_fkey";
            columns: ["fx_rate_id"];
            isOneToOne: false;
            referencedRelation: "fx_rates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "quotes_rfq_id_fkey";
            columns: ["rfq_id"];
            isOneToOne: false;
            referencedRelation: "rfqs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "quotes_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "quotes_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      rate_card_imports: {
        Row: {
          column_map: NonNullable<Json>;
          counts: NonNullable<Json>;
          created_at: string;
          decided_at: string | null;
          decided_by: string | null;
          division_id: string;
          effective_from: string | null;
          errors: NonNullable<Json>;
          file_name: string | null;
          id: string;
          note: string | null;
          proposed_by: string;
          published: Json | null;
          reject_reason: string | null;
          replace_keys: string[];
          rows: NonNullable<Json>;
          source: string;
          status: string;
          submitted_at: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          column_map?: NonNullable<Json>;
          counts?: NonNullable<Json>;
          created_at?: string;
          decided_at?: string | null;
          decided_by?: string | null;
          division_id?: string;
          effective_from?: string | null;
          errors?: NonNullable<Json>;
          file_name?: string | null;
          id?: string;
          note?: string | null;
          proposed_by: string;
          published?: Json | null;
          reject_reason?: string | null;
          replace_keys?: string[];
          rows?: NonNullable<Json>;
          source: string;
          status?: string;
          submitted_at?: string | null;
          updated_at?: string;
        };
        Update: {
          column_map?: NonNullable<Json>;
          counts?: NonNullable<Json>;
          created_at?: string;
          decided_at?: string | null;
          decided_by?: string | null;
          division_id?: string;
          effective_from?: string | null;
          errors?: NonNullable<Json>;
          file_name?: string | null;
          id?: string;
          note?: string | null;
          proposed_by?: string;
          published?: Json | null;
          reject_reason?: string | null;
          replace_keys?: string[];
          rows?: NonNullable<Json>;
          source?: string;
          status?: string;
          submitted_at?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "rate_card_imports_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
        ];
      };
      recommendations: {
        Row: {
          product_id: string;
          recommended_id: string;
          score: number | null;
        };
        ComputedFields: never;
        Insert: {
          product_id: string;
          recommended_id: string;
          score?: number | null;
        };
        Update: {
          product_id?: string;
          recommended_id?: string;
          score?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "recommendations_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "recommendations_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "recommendations_recommended_id_fkey";
            columns: ["recommended_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "recommendations_recommended_id_fkey";
            columns: ["recommended_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      request_files: {
        Row: {
          created_at: string;
          file_kind: string;
          file_name: string;
          from_staff: boolean;
          id: string;
          rfq_id: string | null;
          service_request_id: string | null;
          size_bytes: number | null;
          storage_path: string;
          uploaded_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          file_kind?: string;
          file_name: string;
          from_staff?: boolean;
          id?: string;
          rfq_id?: string | null;
          service_request_id?: string | null;
          size_bytes?: number | null;
          storage_path: string;
          uploaded_by?: string | null;
        };
        Update: {
          created_at?: string;
          file_kind?: string;
          file_name?: string;
          from_staff?: boolean;
          id?: string;
          rfq_id?: string | null;
          service_request_id?: string | null;
          size_bytes?: number | null;
          storage_path?: string;
          uploaded_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "request_files_rfq_id_fkey";
            columns: ["rfq_id"];
            isOneToOne: false;
            referencedRelation: "rfqs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "request_files_service_request_id_fkey";
            columns: ["service_request_id"];
            isOneToOne: false;
            referencedRelation: "service_requests";
            referencedColumns: ["id"];
          },
        ];
      };
      request_messages: {
        Row: {
          author_id: string | null;
          body: string;
          created_at: string;
          from_staff: boolean;
          id: string;
          rfq_id: string | null;
          service_request_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          author_id?: string | null;
          body: string;
          created_at?: string;
          from_staff?: boolean;
          id?: string;
          rfq_id?: string | null;
          service_request_id?: string | null;
        };
        Update: {
          author_id?: string | null;
          body?: string;
          created_at?: string;
          from_staff?: boolean;
          id?: string;
          rfq_id?: string | null;
          service_request_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "request_messages_rfq_id_fkey";
            columns: ["rfq_id"];
            isOneToOne: false;
            referencedRelation: "rfqs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "request_messages_service_request_id_fkey";
            columns: ["service_request_id"];
            isOneToOne: false;
            referencedRelation: "service_requests";
            referencedColumns: ["id"];
          },
        ];
      };
      restore_checks: {
        Row: {
          backup_id: string | null;
          created_at: string;
          data: Json | null;
          detail: string;
          id: string;
          kind: string;
          phase: string;
          restore_id: string | null;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          backup_id?: string | null;
          created_at?: string;
          data?: Json | null;
          detail: string;
          id?: string;
          kind: string;
          phase?: string;
          restore_id?: string | null;
          status: string;
        };
        Update: {
          backup_id?: string | null;
          created_at?: string;
          data?: Json | null;
          detail?: string;
          id?: string;
          kind?: string;
          phase?: string;
          restore_id?: string | null;
          status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "restore_checks_backup_id_fkey";
            columns: ["backup_id"];
            isOneToOne: false;
            referencedRelation: "backups";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "restore_checks_restore_id_fkey";
            columns: ["restore_id"];
            isOneToOne: false;
            referencedRelation: "restore_requests";
            referencedColumns: ["id"];
          },
        ];
      };
      restore_requests: {
        Row: {
          approved_at: string | null;
          approved_by: string | null;
          approver_mfa_at: string | null;
          backup_id: string;
          code: string;
          created_at: string;
          error: string | null;
          finished_at: string | null;
          github_run_id: string | null;
          id: string;
          modules: string[];
          reason: string;
          records: NonNullable<Json>;
          report: Json | null;
          requested_by: string;
          requester_mfa_at: string | null;
          restore_type: string;
          started_at: string | null;
          status: Database["public"]["Enums"]["restore_status"];
          target: string;
          touches_money: boolean;
          trace_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          approved_at?: string | null;
          approved_by?: string | null;
          approver_mfa_at?: string | null;
          backup_id: string;
          code?: string;
          created_at?: string;
          error?: string | null;
          finished_at?: string | null;
          github_run_id?: string | null;
          id?: string;
          modules?: string[];
          reason: string;
          records?: NonNullable<Json>;
          report?: Json | null;
          requested_by: string;
          requester_mfa_at?: string | null;
          restore_type: string;
          started_at?: string | null;
          status?: Database["public"]["Enums"]["restore_status"];
          target: string;
          touches_money?: boolean;
          trace_id?: string | null;
          updated_at?: string;
        };
        Update: {
          approved_at?: string | null;
          approved_by?: string | null;
          approver_mfa_at?: string | null;
          backup_id?: string;
          code?: string;
          created_at?: string;
          error?: string | null;
          finished_at?: string | null;
          github_run_id?: string | null;
          id?: string;
          modules?: string[];
          reason?: string;
          records?: NonNullable<Json>;
          report?: Json | null;
          requested_by?: string;
          requester_mfa_at?: string | null;
          restore_type?: string;
          started_at?: string | null;
          status?: Database["public"]["Enums"]["restore_status"];
          target?: string;
          touches_money?: boolean;
          trace_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "restore_requests_backup_id_fkey";
            columns: ["backup_id"];
            isOneToOne: false;
            referencedRelation: "backups";
            referencedColumns: ["id"];
          },
        ];
      };
      rfq_lines: {
        Row: {
          created_at: string;
          customisation: string[];
          id: string;
          idem_key: string | null;
          line_no: number;
          notes: string | null;
          product_id: string | null;
          quantity: number;
          rfq_id: string;
          target_price_minor: number | null;
          title: string;
          unit: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          customisation?: string[];
          id?: string;
          idem_key?: string | null;
          line_no: number;
          notes?: string | null;
          product_id?: string | null;
          quantity: number;
          rfq_id: string;
          target_price_minor?: number | null;
          title: string;
          unit?: string;
        };
        Update: {
          created_at?: string;
          customisation?: string[];
          id?: string;
          idem_key?: string | null;
          line_no?: number;
          notes?: string | null;
          product_id?: string | null;
          quantity?: number;
          rfq_id?: string;
          target_price_minor?: number | null;
          title?: string;
          unit?: string;
        };
        Relationships: [
          {
            foreignKeyName: "rfq_lines_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "rfq_lines_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "rfq_lines_rfq_id_fkey";
            columns: ["rfq_id"];
            isOneToOne: false;
            referencedRelation: "rfqs";
            referencedColumns: ["id"];
          },
        ];
      };
      rfqs: {
        Row: {
          assigned_to: string | null;
          category_id: string | null;
          code: string;
          created_at: string;
          created_by: string | null;
          currency: string;
          destination_city: string | null;
          destination_country: string | null;
          details: string | null;
          division_id: string;
          expires_at: string | null;
          fee_minor: number;
          id: string;
          incoterm: string | null;
          is_seed: boolean;
          needed_by: string | null;
          org_id: string;
          product_id: string | null;
          quantity: number;
          status: Database["public"]["Enums"]["rfq_status"];
          target_price_cents: number | null;
          title: string;
          trace_id: string | null;
          unit: string | null;
          updated_at: string;
          division_of_rfq: string | null;
        };
        ComputedFields: "division_of_rfq";
        Insert: {
          assigned_to?: string | null;
          category_id?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          destination_city?: string | null;
          destination_country?: string | null;
          details?: string | null;
          division_id: string;
          expires_at?: string | null;
          fee_minor?: number;
          id?: string;
          incoterm?: string | null;
          is_seed?: boolean;
          needed_by?: string | null;
          org_id: string;
          product_id?: string | null;
          quantity: number;
          status?: Database["public"]["Enums"]["rfq_status"];
          target_price_cents?: number | null;
          title: string;
          trace_id?: string | null;
          unit?: string | null;
          updated_at?: string;
        };
        Update: {
          assigned_to?: string | null;
          category_id?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          destination_city?: string | null;
          destination_country?: string | null;
          details?: string | null;
          division_id?: string;
          expires_at?: string | null;
          fee_minor?: number;
          id?: string;
          incoterm?: string | null;
          is_seed?: boolean;
          needed_by?: string | null;
          org_id?: string;
          product_id?: string | null;
          quantity?: number;
          status?: Database["public"]["Enums"]["rfq_status"];
          target_price_cents?: number | null;
          title?: string;
          trace_id?: string | null;
          unit?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "rfqs_category_id_fkey";
            columns: ["category_id"];
            isOneToOne: false;
            referencedRelation: "categories";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "rfqs_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "rfqs_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "rfqs_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "rfqs_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      role_permissions: {
        Row: {
          action: string;
          area: string;
          role_code: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          area: string;
          role_code: string;
        };
        Update: {
          action?: string;
          area?: string;
          role_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "role_permissions_area_fkey";
            columns: ["area"];
            isOneToOne: false;
            referencedRelation: "permission_areas";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "role_permissions_role_code_fkey";
            columns: ["role_code"];
            isOneToOne: false;
            referencedRelation: "roles";
            referencedColumns: ["code"];
          },
        ];
      };
      roles: {
        Row: {
          code: string;
          description: string | null;
          is_staff: boolean;
          name: string;
          sort: number;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          description?: string | null;
          is_staff?: boolean;
          name: string;
          sort?: number;
        };
        Update: {
          code?: string;
          description?: string | null;
          is_staff?: boolean;
          name?: string;
          sort?: number;
        };
        Relationships: [];
      };
      saas_billing_overrides: {
        Row: {
          extra_trial_days: number | null;
          kind: string;
          org_id: string;
          reason: string;
          set_at: string;
          set_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          extra_trial_days?: number | null;
          kind: string;
          org_id: string;
          reason: string;
          set_at?: string;
          set_by?: string | null;
        };
        Update: {
          extra_trial_days?: number | null;
          kind?: string;
          org_id?: string;
          reason?: string;
          set_at?: string;
          set_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "saas_billing_overrides_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: true;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      saas_billing_settings: {
        Row: {
          approved_at: string | null;
          approved_by: string | null;
          enabled: boolean;
          enabled_at: string | null;
          grace_days: number;
          id: number;
          one_trial_per_org: boolean;
          pending_enabled: boolean | null;
          pending_scheduled_start: string | null;
          proposal_reason: string | null;
          proposed_at: string | null;
          proposed_by: string | null;
          scheduled_start: string | null;
          trial_days: number;
          trial_start_mode: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          approved_at?: string | null;
          approved_by?: string | null;
          enabled?: boolean;
          enabled_at?: string | null;
          grace_days?: number;
          id?: number;
          one_trial_per_org?: boolean;
          pending_enabled?: boolean | null;
          pending_scheduled_start?: string | null;
          proposal_reason?: string | null;
          proposed_at?: string | null;
          proposed_by?: string | null;
          scheduled_start?: string | null;
          trial_days?: number;
          trial_start_mode?: string;
          updated_at?: string;
        };
        Update: {
          approved_at?: string | null;
          approved_by?: string | null;
          enabled?: boolean;
          enabled_at?: string | null;
          grace_days?: number;
          id?: number;
          one_trial_per_org?: boolean;
          pending_enabled?: boolean | null;
          pending_scheduled_start?: string | null;
          proposal_reason?: string | null;
          proposed_at?: string | null;
          proposed_by?: string | null;
          scheduled_start?: string | null;
          trial_days?: number;
          trial_start_mode?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      saas_plans: {
        Row: {
          active: boolean;
          billing_interval: string;
          code: string;
          created_at: string;
          currency: string;
          description: string | null;
          division_id: string;
          is_test: boolean;
          name: string;
          price_cents: number;
          service: string;
          sort_order: number;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          billing_interval: string;
          code: string;
          created_at?: string;
          currency?: string;
          description?: string | null;
          division_id: string;
          is_test?: boolean;
          name: string;
          price_cents: number;
          service: string;
          sort_order?: number;
        };
        Update: {
          active?: boolean;
          billing_interval?: string;
          code?: string;
          created_at?: string;
          currency?: string;
          description?: string | null;
          division_id?: string;
          is_test?: boolean;
          name?: string;
          price_cents?: number;
          service?: string;
          sort_order?: number;
        };
        Relationships: [
          {
            foreignKeyName: "saas_plans_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
        ];
      };
      saas_subscriptions: {
        Row: {
          cancel_at_period_end: boolean;
          cancelled_at: string | null;
          created_at: string;
          created_by: string | null;
          current_document_id: string | null;
          current_period_end: string;
          current_period_start: string;
          division_id: string;
          grace_warned_at: string | null;
          id: string;
          org_id: string;
          payment_option: string;
          plan_code: string;
          saved_payment_method_id: string | null;
          status: string;
          suspended_at: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          cancel_at_period_end?: boolean;
          cancelled_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          current_document_id?: string | null;
          current_period_end: string;
          current_period_start?: string;
          division_id: string;
          grace_warned_at?: string | null;
          id?: string;
          org_id: string;
          payment_option?: string;
          plan_code: string;
          saved_payment_method_id?: string | null;
          status?: string;
          suspended_at?: string | null;
          updated_at?: string;
        };
        Update: {
          cancel_at_period_end?: boolean;
          cancelled_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          current_document_id?: string | null;
          current_period_end?: string;
          current_period_start?: string;
          division_id?: string;
          grace_warned_at?: string | null;
          id?: string;
          org_id?: string;
          payment_option?: string;
          plan_code?: string;
          saved_payment_method_id?: string | null;
          status?: string;
          suspended_at?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "saas_subscriptions_current_document_id_fkey";
            columns: ["current_document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "saas_subscriptions_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "saas_subscriptions_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "saas_subscriptions_plan_code_fkey";
            columns: ["plan_code"];
            isOneToOne: false;
            referencedRelation: "saas_plans";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "saas_subscriptions_saved_payment_method_id_fkey";
            columns: ["saved_payment_method_id"];
            isOneToOne: false;
            referencedRelation: "customer_payment_methods";
            referencedColumns: ["id"];
          },
        ];
      };
      saved_views: {
        Row: {
          columns: NonNullable<Json>;
          created_at: string;
          filters: NonNullable<Json>;
          id: string;
          is_default: boolean;
          name: string;
          page: string;
          scope: Database["public"]["Enums"]["saved_view_scope"];
          shared_role: string | null;
          sort: NonNullable<Json>;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          columns?: NonNullable<Json>;
          created_at?: string;
          filters?: NonNullable<Json>;
          id?: string;
          is_default?: boolean;
          name: string;
          page: string;
          scope?: Database["public"]["Enums"]["saved_view_scope"];
          shared_role?: string | null;
          sort?: NonNullable<Json>;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          columns?: NonNullable<Json>;
          created_at?: string;
          filters?: NonNullable<Json>;
          id?: string;
          is_default?: boolean;
          name?: string;
          page?: string;
          scope?: Database["public"]["Enums"]["saved_view_scope"];
          shared_role?: string | null;
          sort?: NonNullable<Json>;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "saved_views_shared_role_fkey";
            columns: ["shared_role"];
            isOneToOne: false;
            referencedRelation: "roles";
            referencedColumns: ["code"];
          },
        ];
      };
      service_prices: {
        Row: {
          amount_minor: number;
          created_at: string;
          created_by: string | null;
          currency: string;
          effective_from: string;
          id: string;
          service_code: string;
        };
        ComputedFields: never;
        Insert: {
          amount_minor: number;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          effective_from?: string;
          id?: string;
          service_code: string;
        };
        Update: {
          amount_minor?: number;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          effective_from?: string;
          id?: string;
          service_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "service_prices_service_code_fkey";
            columns: ["service_code"];
            isOneToOne: false;
            referencedRelation: "services";
            referencedColumns: ["code"];
          },
        ];
      };
      service_requests: {
        Row: {
          assigned_to: string | null;
          code: string;
          created_at: string;
          created_by: string | null;
          currency: string;
          details: NonNullable<Json>;
          division_id: string;
          fee_minor: number;
          fx_rate_id: string | null;
          id: string;
          idempotency_key: string | null;
          is_seed: boolean;
          order_id: string | null;
          org_id: string;
          paid_via: string | null;
          product_id: string | null;
          report_path: string | null;
          service_code: string;
          status: Database["public"]["Enums"]["service_request_status"];
          trace_id: string | null;
          updated_at: string;
          division_of_service_request: string | null;
        };
        ComputedFields: "division_of_service_request";
        Insert: {
          assigned_to?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          details?: NonNullable<Json>;
          division_id: string;
          fee_minor?: number;
          fx_rate_id?: string | null;
          id?: string;
          idempotency_key?: string | null;
          is_seed?: boolean;
          order_id?: string | null;
          org_id: string;
          paid_via?: string | null;
          product_id?: string | null;
          report_path?: string | null;
          service_code: string;
          status?: Database["public"]["Enums"]["service_request_status"];
          trace_id?: string | null;
          updated_at?: string;
        };
        Update: {
          assigned_to?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          details?: NonNullable<Json>;
          division_id?: string;
          fee_minor?: number;
          fx_rate_id?: string | null;
          id?: string;
          idempotency_key?: string | null;
          is_seed?: boolean;
          order_id?: string | null;
          org_id?: string;
          paid_via?: string | null;
          product_id?: string | null;
          report_path?: string | null;
          service_code?: string;
          status?: Database["public"]["Enums"]["service_request_status"];
          trace_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "service_requests_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_requests_fx_rate_id_fkey";
            columns: ["fx_rate_id"];
            isOneToOne: false;
            referencedRelation: "fx_rates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_requests_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_requests_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "service_requests_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "service_requests_service_code_fkey";
            columns: ["service_code"];
            isOneToOne: false;
            referencedRelation: "services";
            referencedColumns: ["code"];
          },
        ];
      };
      services: {
        Row: {
          active: boolean;
          code: string;
          created_at: string;
          description: string | null;
          name: string;
          sort: number;
          unit: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          code: string;
          created_at?: string;
          description?: string | null;
          name: string;
          sort?: number;
          unit?: string;
        };
        Update: {
          active?: boolean;
          code?: string;
          created_at?: string;
          description?: string | null;
          name?: string;
          sort?: number;
          unit?: string;
        };
        Relationships: [];
      };
      shipments: {
        Row: {
          bl_consignee: string | null;
          bl_number: string | null;
          bl_release_state: string;
          bl_released_at: string | null;
          bl_released_by: string | null;
          bl_type: string | null;
          carrier_code: string;
          code: string;
          created_at: string;
          currency: string;
          division_id: string;
          eta: string | null;
          id: string;
          is_seed: boolean;
          label_url: string | null;
          last_event_at: string | null;
          order_id: string | null;
          org_id: string;
          parcels: number | null;
          rate_cents: number | null;
          service_code: string | null;
          status: Database["public"]["Enums"]["shipment_status"];
          store_order_id: string | null;
          trace_id: string | null;
          tracking_no: string | null;
          tracking_token: string | null;
          weight_kg: number | null;
          division_of_shipment: string | null;
        };
        ComputedFields: "division_of_shipment";
        Insert: {
          bl_consignee?: string | null;
          bl_number?: string | null;
          bl_release_state?: string;
          bl_released_at?: string | null;
          bl_released_by?: string | null;
          bl_type?: string | null;
          carrier_code: string;
          code?: string;
          created_at?: string;
          currency?: string;
          division_id: string;
          eta?: string | null;
          id?: string;
          is_seed?: boolean;
          label_url?: string | null;
          last_event_at?: string | null;
          order_id?: string | null;
          org_id: string;
          parcels?: number | null;
          rate_cents?: number | null;
          service_code?: string | null;
          status?: Database["public"]["Enums"]["shipment_status"];
          store_order_id?: string | null;
          trace_id?: string | null;
          tracking_no?: string | null;
          tracking_token?: string | null;
          weight_kg?: number | null;
        };
        Update: {
          bl_consignee?: string | null;
          bl_number?: string | null;
          bl_release_state?: string;
          bl_released_at?: string | null;
          bl_released_by?: string | null;
          bl_type?: string | null;
          carrier_code?: string;
          code?: string;
          created_at?: string;
          currency?: string;
          division_id?: string;
          eta?: string | null;
          id?: string;
          is_seed?: boolean;
          label_url?: string | null;
          last_event_at?: string | null;
          order_id?: string | null;
          org_id?: string;
          parcels?: number | null;
          rate_cents?: number | null;
          service_code?: string | null;
          status?: Database["public"]["Enums"]["shipment_status"];
          store_order_id?: string | null;
          trace_id?: string | null;
          tracking_no?: string | null;
          tracking_token?: string | null;
          weight_kg?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "shipments_carrier_code_fkey";
            columns: ["carrier_code"];
            isOneToOne: false;
            referencedRelation: "carriers";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "shipments_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "shipments_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "order_factory";
            referencedColumns: ["order_id"];
          },
          {
            foreignKeyName: "shipments_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "shipments_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
        ];
      };
      shipping_rate_cards: {
        Row: {
          active: boolean;
          allows_battery: boolean;
          allows_liquid: boolean;
          allows_magnet: boolean;
          allows_powder: boolean;
          base_cents: number;
          carrier_code: string;
          carrier_service_code: string;
          country: string;
          created_at: string;
          created_by: string | null;
          days_max: number;
          days_min: number;
          division_id: string;
          effective_from: string;
          fuel_surcharge_bp: number;
          id: string;
          import_id: string | null;
          max_weight_g: number;
          method: string;
          per_100g_cents: number;
          remote_area_fee_cents: number | null;
          service_label: string | null;
          step_g: number;
          used_count: number;
          version: number;
          volumetric_divisor: number;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          allows_battery?: boolean;
          allows_liquid?: boolean;
          allows_magnet?: boolean;
          allows_powder?: boolean;
          base_cents: number;
          carrier_code: string;
          carrier_service_code: string;
          country: string;
          created_at?: string;
          created_by?: string | null;
          days_max: number;
          days_min: number;
          division_id?: string;
          effective_from?: string;
          fuel_surcharge_bp?: number;
          id?: string;
          import_id?: string | null;
          max_weight_g?: number;
          method: string;
          per_100g_cents: number;
          remote_area_fee_cents?: number | null;
          service_label?: string | null;
          step_g?: number;
          used_count?: number;
          version?: number;
          volumetric_divisor?: number;
        };
        Update: {
          active?: boolean;
          allows_battery?: boolean;
          allows_liquid?: boolean;
          allows_magnet?: boolean;
          allows_powder?: boolean;
          base_cents?: number;
          carrier_code?: string;
          carrier_service_code?: string;
          country?: string;
          created_at?: string;
          created_by?: string | null;
          days_max?: number;
          days_min?: number;
          division_id?: string;
          effective_from?: string;
          fuel_surcharge_bp?: number;
          id?: string;
          import_id?: string | null;
          max_weight_g?: number;
          method?: string;
          per_100g_cents?: number;
          remote_area_fee_cents?: number | null;
          service_label?: string | null;
          step_g?: number;
          used_count?: number;
          version?: number;
          volumetric_divisor?: number;
        };
        Relationships: [
          {
            foreignKeyName: "shipping_rate_cards_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "shipping_rate_cards_import_id_fkey";
            columns: ["import_id"];
            isOneToOne: false;
            referencedRelation: "rate_card_imports";
            referencedColumns: ["id"];
          },
        ];
      };
      shop_cart_items: {
        Row: {
          added_by: string | null;
          created_at: string;
          currency: string;
          id: string;
          kind: Database["public"]["Enums"]["shop_cart_kind"];
          org_id: string;
          pool_id: string | null;
          product_id: string | null;
          qty: number;
          ref_id: string;
          saved_for_later: boolean;
          seq: number;
          unit_price_minor: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          added_by?: string | null;
          created_at?: string;
          currency?: string;
          id?: string;
          kind: Database["public"]["Enums"]["shop_cart_kind"];
          org_id: string;
          pool_id?: string | null;
          product_id?: string | null;
          qty: number;
          ref_id: string;
          saved_for_later?: boolean;
          seq?: never;
          unit_price_minor: number;
          updated_at?: string;
        };
        Update: {
          added_by?: string | null;
          created_at?: string;
          currency?: string;
          id?: string;
          kind?: Database["public"]["Enums"]["shop_cart_kind"];
          org_id?: string;
          pool_id?: string | null;
          product_id?: string | null;
          qty?: number;
          ref_id?: string;
          saved_for_later?: boolean;
          seq?: never;
          unit_price_minor?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "shop_cart_items_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "shop_cart_items_pool_id_fkey";
            columns: ["pool_id"];
            isOneToOne: false;
            referencedRelation: "pools";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "shop_cart_items_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "shop_cart_items_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      shop_carts: {
        Row: {
          created_at: string;
          id: string;
          org_id: string;
          ship_to_city: string | null;
          ship_to_country: string | null;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          org_id: string;
          ship_to_city?: string | null;
          ship_to_country?: string | null;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          created_at?: string;
          id?: string;
          org_id?: string;
          ship_to_city?: string | null;
          ship_to_country?: string | null;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "shop_carts_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: true;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      site_media: {
        Row: {
          alt: string;
          default_src: string;
          height: number;
          key: string;
          label: string;
          path: string | null;
          sort: number;
          updated_at: string;
          updated_by: string | null;
          width: number;
        };
        ComputedFields: never;
        Insert: {
          alt?: string;
          default_src: string;
          height?: number;
          key: string;
          label: string;
          path?: string | null;
          sort?: number;
          updated_at?: string;
          updated_by?: string | null;
          width?: number;
        };
        Update: {
          alt?: string;
          default_src?: string;
          height?: number;
          key?: string;
          label?: string;
          path?: string | null;
          sort?: number;
          updated_at?: string;
          updated_by?: string | null;
          width?: number;
        };
        Relationships: [];
      };
      site_settings: {
        Row: {
          description: string | null;
          is_public: boolean;
          key: string;
          updated_at: string;
          updated_by: string | null;
          value: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          description?: string | null;
          is_public?: boolean;
          key: string;
          updated_at?: string;
          updated_by?: string | null;
          value: NonNullable<Json>;
        };
        Update: {
          description?: string | null;
          is_public?: boolean;
          key?: string;
          updated_at?: string;
          updated_by?: string | null;
          value?: NonNullable<Json>;
        };
        Relationships: [];
      };
      sku_reservations: {
        Row: {
          created_at: string;
          product_id: string;
          sku_norm: string;
          supplier_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          product_id: string;
          sku_norm: string;
          supplier_id?: string | null;
        };
        Update: {
          created_at?: string;
          product_id?: string;
          sku_norm?: string;
          supplier_id?: string | null;
        };
        Relationships: [];
      };
      sla_policies: {
        Row: {
          first_response_hours: number;
          priority: string;
          resolve_hours: number;
        };
        ComputedFields: never;
        Insert: {
          first_response_hours: number;
          priority: string;
          resolve_hours: number;
        };
        Update: {
          first_response_hours?: number;
          priority?: string;
          resolve_hours?: number;
        };
        Relationships: [];
      };
      source_connections: {
        Row: {
          created_at: string;
          id: string;
          source: string;
          status: string;
          supplier_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          source: string;
          status?: string;
          supplier_id?: string | null;
        };
        Update: {
          created_at?: string;
          id?: string;
          source?: string;
          status?: string;
          supplier_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "source_connections_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "source_connections_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      staff_approvals: {
        Row: {
          amount_minor: number;
          amount_usd_minor: number;
          approved_by: string | null;
          code: string;
          currency: string;
          decided_at: string | null;
          decided_ip: unknown;
          decision_note: string | null;
          details: NonNullable<Json>;
          executed_at: string | null;
          executed_by: string | null;
          id: string;
          kind: string;
          limit_usd_minor: number;
          org_id: string | null;
          reason: string;
          ref_id: string;
          ref_type: string;
          requested_at: string;
          requested_by: string;
          requested_ip: unknown;
          status: Database["public"]["Enums"]["staff_approval_status"];
        };
        ComputedFields: never;
        Insert: {
          amount_minor: number;
          amount_usd_minor: number;
          approved_by?: string | null;
          code?: string;
          currency: string;
          decided_at?: string | null;
          decided_ip?: unknown;
          decision_note?: string | null;
          details?: NonNullable<Json>;
          executed_at?: string | null;
          executed_by?: string | null;
          id?: string;
          kind: string;
          limit_usd_minor: number;
          org_id?: string | null;
          reason: string;
          ref_id: string;
          ref_type: string;
          requested_at?: string;
          requested_by: string;
          requested_ip?: unknown;
          status?: Database["public"]["Enums"]["staff_approval_status"];
        };
        Update: {
          amount_minor?: number;
          amount_usd_minor?: number;
          approved_by?: string | null;
          code?: string;
          currency?: string;
          decided_at?: string | null;
          decided_ip?: unknown;
          decision_note?: string | null;
          details?: NonNullable<Json>;
          executed_at?: string | null;
          executed_by?: string | null;
          id?: string;
          kind?: string;
          limit_usd_minor?: number;
          org_id?: string | null;
          reason?: string;
          ref_id?: string;
          ref_type?: string;
          requested_at?: string;
          requested_by?: string;
          requested_ip?: unknown;
          status?: Database["public"]["Enums"]["staff_approval_status"];
        };
        Relationships: [
          {
            foreignKeyName: "staff_approvals_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      staff_backup_codes: {
        Row: {
          code_hash: string;
          created_at: string;
          id: string;
          used_at: string | null;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          code_hash: string;
          created_at?: string;
          id?: string;
          used_at?: string | null;
          user_id: string;
        };
        Update: {
          code_hash?: string;
          created_at?: string;
          id?: string;
          used_at?: string | null;
          user_id?: string;
        };
        Relationships: [];
      };
      staff_notification_reads: {
        Row: {
          notification_id: string;
          read_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          notification_id: string;
          read_at?: string;
          user_id: string;
        };
        Update: {
          notification_id?: string;
          read_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "staff_notification_reads_notification_id_fkey";
            columns: ["notification_id"];
            isOneToOne: false;
            referencedRelation: "staff_notifications";
            referencedColumns: ["id"];
          },
        ];
      };
      staff_notifications: {
        Row: {
          actor_id: string | null;
          body: string | null;
          created_at: string;
          dedupe_key: string | null;
          id: string;
          kind: string;
          link: string | null;
          read_at: string | null;
          ref_id: string | null;
          ref_type: string | null;
          role_code: string | null;
          title: string;
          user_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          body?: string | null;
          created_at?: string;
          dedupe_key?: string | null;
          id?: string;
          kind: string;
          link?: string | null;
          read_at?: string | null;
          ref_id?: string | null;
          ref_type?: string | null;
          role_code?: string | null;
          title: string;
          user_id?: string | null;
        };
        Update: {
          actor_id?: string | null;
          body?: string | null;
          created_at?: string;
          dedupe_key?: string | null;
          id?: string;
          kind?: string;
          link?: string | null;
          read_at?: string | null;
          ref_id?: string | null;
          ref_type?: string | null;
          role_code?: string | null;
          title?: string;
          user_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "staff_notifications_role_code_fkey";
            columns: ["role_code"];
            isOneToOne: false;
            referencedRelation: "roles";
            referencedColumns: ["code"];
          },
        ];
      };
      status_history: {
        Row: {
          actor_id: string | null;
          created_at: string;
          entity: string;
          entity_id: string;
          from_status: string | null;
          id: number;
          reason: string | null;
          to_status: string;
          trace_id: string | null;
          txid: number | null;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          created_at?: string;
          entity: string;
          entity_id: string;
          from_status?: string | null;
          id?: number;
          reason?: string | null;
          to_status: string;
          trace_id?: string | null;
          txid?: number | null;
        };
        Update: {
          actor_id?: string | null;
          created_at?: string;
          entity?: string;
          entity_id?: string;
          from_status?: string | null;
          id?: number;
          reason?: string | null;
          to_status?: string;
          trace_id?: string | null;
          txid?: number | null;
        };
        Relationships: [];
      };
      status_mappings: {
        Row: {
          created_at: string;
          id: string;
          merchant_label: string;
          merchant_status: string;
          sort: number;
          source_domain: string;
          source_status: string;
          staff_stage: string | null;
          target: string;
          triggers_escrow_clock: boolean;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          merchant_label: string;
          merchant_status: string;
          sort?: number;
          source_domain: string;
          source_status: string;
          staff_stage?: string | null;
          target: string;
          triggers_escrow_clock?: boolean;
        };
        Update: {
          created_at?: string;
          id?: string;
          merchant_label?: string;
          merchant_status?: string;
          sort?: number;
          source_domain?: string;
          source_status?: string;
          staff_stage?: string | null;
          target?: string;
          triggers_escrow_clock?: boolean;
        };
        Relationships: [];
      };
      store_connections: {
        Row: {
          connected_at: string | null;
          created_at: string;
          detected_platform: string | null;
          disconnected_at: string | null;
          division_id: string;
          external_store_id: string | null;
          fulfillment_service_id: string | null;
          id: string;
          last_error: string | null;
          last_error_at: string | null;
          last_sync_at: string | null;
          octopus_location_id: string | null;
          org_id: string;
          platform: string;
          remote_webhook_ids: string[] | null;
          scopes: string[] | null;
          shop_currency: string | null;
          shop_domain: string;
          shop_name: string | null;
          status: string;
          status_reason: string | null;
          store_url: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          connected_at?: string | null;
          created_at?: string;
          detected_platform?: string | null;
          disconnected_at?: string | null;
          division_id?: string;
          external_store_id?: string | null;
          fulfillment_service_id?: string | null;
          id?: string;
          last_error?: string | null;
          last_error_at?: string | null;
          last_sync_at?: string | null;
          octopus_location_id?: string | null;
          org_id: string;
          platform?: string;
          remote_webhook_ids?: string[] | null;
          scopes?: string[] | null;
          shop_currency?: string | null;
          shop_domain: string;
          shop_name?: string | null;
          status?: string;
          status_reason?: string | null;
          store_url?: string | null;
          updated_at?: string;
        };
        Update: {
          connected_at?: string | null;
          created_at?: string;
          detected_platform?: string | null;
          disconnected_at?: string | null;
          division_id?: string;
          external_store_id?: string | null;
          fulfillment_service_id?: string | null;
          id?: string;
          last_error?: string | null;
          last_error_at?: string | null;
          last_sync_at?: string | null;
          octopus_location_id?: string | null;
          org_id?: string;
          platform?: string;
          remote_webhook_ids?: string[] | null;
          scopes?: string[] | null;
          shop_currency?: string | null;
          shop_domain?: string;
          shop_name?: string | null;
          status?: string;
          status_reason?: string | null;
          store_url?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "store_connections_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "store_connections_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      store_credentials: {
        Row: {
          ciphertext: string;
          connection_id: string;
          created_at: string;
          expires_at: string | null;
          id: string;
          key_version: number;
          kind: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          ciphertext: string;
          connection_id: string;
          created_at?: string;
          expires_at?: string | null;
          id?: string;
          key_version: number;
          kind: string;
          updated_at?: string;
        };
        Update: {
          ciphertext?: string;
          connection_id?: string;
          created_at?: string;
          expires_at?: string | null;
          id?: string;
          key_version?: number;
          kind?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "store_credentials_connection_id_fkey";
            columns: ["connection_id"];
            isOneToOne: false;
            referencedRelation: "store_connections";
            referencedColumns: ["id"];
          },
        ];
      };
      store_oauth_states: {
        Row: {
          created_at: string;
          created_by: string | null;
          expires_at: string;
          id: string;
          org_id: string;
          platform: string;
          redirect_path: string | null;
          shop_domain: string | null;
          state_hash: string;
          store_url: string | null;
          used_at: string | null;
          verifier_ciphertext: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          expires_at?: string;
          id?: string;
          org_id: string;
          platform: string;
          redirect_path?: string | null;
          shop_domain?: string | null;
          state_hash: string;
          store_url?: string | null;
          used_at?: string | null;
          verifier_ciphertext?: string | null;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          expires_at?: string;
          id?: string;
          org_id?: string;
          platform?: string;
          redirect_path?: string | null;
          shop_domain?: string | null;
          state_hash?: string;
          store_url?: string | null;
          used_at?: string | null;
          verifier_ciphertext?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "store_oauth_states_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      store_order_items: {
        Row: {
          buyer_unit_price_cents: number | null;
          created_at: string;
          declared_usd_cents: number;
          fulfilment_type: string;
          id: string;
          item_id: string;
          line_product_cents: number;
          model_no: string;
          product_id: string;
          qty: number;
          store_order_id: string;
          title_snapshot: string;
          unit_product_cents: number;
          variant_id: string;
          variant_label: string | null;
        };
        ComputedFields: never;
        Insert: {
          buyer_unit_price_cents?: number | null;
          created_at?: string;
          declared_usd_cents: number;
          fulfilment_type: string;
          id?: string;
          item_id: string;
          line_product_cents: number;
          model_no: string;
          product_id: string;
          qty: number;
          store_order_id: string;
          title_snapshot: string;
          unit_product_cents: number;
          variant_id: string;
          variant_label?: string | null;
        };
        Update: {
          buyer_unit_price_cents?: number | null;
          created_at?: string;
          declared_usd_cents?: number;
          fulfilment_type?: string;
          id?: string;
          item_id?: string;
          line_product_cents?: number;
          model_no?: string;
          product_id?: string;
          qty?: number;
          store_order_id?: string;
          title_snapshot?: string;
          unit_product_cents?: number;
          variant_id?: string;
          variant_label?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "store_order_items_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "store_order_items_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "dropship_products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "store_order_items_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "store_order_items_variant_id_fkey";
            columns: ["variant_id"];
            isOneToOne: false;
            referencedRelation: "dropship_variants";
            referencedColumns: ["id"];
          },
        ];
      };
      store_orders: {
        Row: {
          actual_pack_weight_g: number | null;
          billed_weight_g: number | null;
          buyer_currency: string;
          buyer_name: string;
          buyer_phone: string | null;
          cancel_reason: string | null;
          cancelled_at: string | null;
          channel: string;
          created_at: string;
          created_by: string | null;
          delivered_at: string | null;
          destination_country: string;
          division_id: string;
          duties_cents: number | null;
          duty_rate_version_id: string | null;
          escrow_hold_id: string | null;
          external_order_id: string | null;
          external_order_name: string | null;
          fee_version_id: string | null;
          fx_rate_to_usd: number | null;
          hold_reason: string | null;
          id: string;
          incoterm: string;
          is_test: boolean;
          kind: string;
          merchant_status: string;
          order_number: string;
          org_id: string;
          payment_state: string;
          processing_cents: number;
          product_cents: number;
          shipping_address: NonNullable<Json>;
          shipping_cents: number;
          shipping_method: string;
          shipping_rate_card_id: string | null;
          staff_stage: string;
          subtotal_cents: number | null;
          total_cents: number | null;
          trace_id: string | null;
          updated_at: string;
          vat_cents: number;
          vat_label: string | null;
          vat_rate_bp: number;
          wallet_hold_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          actual_pack_weight_g?: number | null;
          billed_weight_g?: number | null;
          buyer_currency: string;
          buyer_name: string;
          buyer_phone?: string | null;
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          channel: string;
          created_at?: string;
          created_by?: string | null;
          delivered_at?: string | null;
          destination_country: string;
          division_id?: string;
          duties_cents?: number | null;
          duty_rate_version_id?: string | null;
          escrow_hold_id?: string | null;
          external_order_id?: string | null;
          external_order_name?: string | null;
          fee_version_id?: string | null;
          fx_rate_to_usd?: number | null;
          hold_reason?: string | null;
          id?: string;
          incoterm?: string;
          is_test?: boolean;
          kind?: string;
          merchant_status?: string;
          order_number?: string;
          org_id: string;
          payment_state?: string;
          processing_cents?: number;
          product_cents?: number;
          shipping_address: NonNullable<Json>;
          shipping_cents?: number;
          shipping_method: string;
          shipping_rate_card_id?: string | null;
          staff_stage?: string;
          subtotal_cents?: number | null;
          total_cents?: number | null;
          trace_id?: string | null;
          updated_at?: string;
          vat_cents?: number;
          vat_label?: string | null;
          vat_rate_bp?: number;
          wallet_hold_id?: string | null;
        };
        Update: {
          actual_pack_weight_g?: number | null;
          billed_weight_g?: number | null;
          buyer_currency?: string;
          buyer_name?: string;
          buyer_phone?: string | null;
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          channel?: string;
          created_at?: string;
          created_by?: string | null;
          delivered_at?: string | null;
          destination_country?: string;
          division_id?: string;
          duties_cents?: number | null;
          duty_rate_version_id?: string | null;
          escrow_hold_id?: string | null;
          external_order_id?: string | null;
          external_order_name?: string | null;
          fee_version_id?: string | null;
          fx_rate_to_usd?: number | null;
          hold_reason?: string | null;
          id?: string;
          incoterm?: string;
          is_test?: boolean;
          kind?: string;
          merchant_status?: string;
          order_number?: string;
          org_id?: string;
          payment_state?: string;
          processing_cents?: number;
          product_cents?: number;
          shipping_address?: NonNullable<Json>;
          shipping_cents?: number;
          shipping_method?: string;
          shipping_rate_card_id?: string | null;
          staff_stage?: string;
          subtotal_cents?: number | null;
          total_cents?: number | null;
          trace_id?: string | null;
          updated_at?: string;
          vat_cents?: number;
          vat_label?: string | null;
          vat_rate_bp?: number;
          wallet_hold_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "store_orders_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "store_orders_duty_rate_version_id_fkey";
            columns: ["duty_rate_version_id"];
            isOneToOne: false;
            referencedRelation: "duty_rate_versions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "store_orders_escrow_hold_id_fkey";
            columns: ["escrow_hold_id"];
            isOneToOne: false;
            referencedRelation: "escrow_holds";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "store_orders_fee_version_id_fkey";
            columns: ["fee_version_id"];
            isOneToOne: false;
            referencedRelation: "fee_versions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "store_orders_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "store_orders_shipping_rate_card_id_fkey";
            columns: ["shipping_rate_card_id"];
            isOneToOne: false;
            referencedRelation: "shipping_rate_cards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "store_orders_wallet_hold_id_fkey";
            columns: ["wallet_hold_id"];
            isOneToOne: false;
            referencedRelation: "wallet_holds";
            referencedColumns: ["id"];
          },
        ];
      };
      supplier_applications: {
        Row: {
          categories: string[];
          city: string;
          company_name: string;
          contact_email: string;
          contact_name: string;
          contact_phone: string | null;
          created_at: string;
          first_approved_at: string | null;
          first_approved_by: string | null;
          id: string;
          ip_country: string | null;
          notes: string | null;
          product_sheet_path: string | null;
          province: string | null;
          reference: string;
          review_note: string | null;
          reviewed_at: string | null;
          reviewed_by: string | null;
          status: string;
          store_url: string | null;
          uscc: string | null;
          website: string | null;
          wechat: string | null;
        };
        ComputedFields: never;
        Insert: {
          categories?: string[];
          city: string;
          company_name: string;
          contact_email: string;
          contact_name: string;
          contact_phone?: string | null;
          created_at?: string;
          first_approved_at?: string | null;
          first_approved_by?: string | null;
          id?: string;
          ip_country?: string | null;
          notes?: string | null;
          product_sheet_path?: string | null;
          province?: string | null;
          reference?: string;
          review_note?: string | null;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          status?: string;
          store_url?: string | null;
          uscc?: string | null;
          website?: string | null;
          wechat?: string | null;
        };
        Update: {
          categories?: string[];
          city?: string;
          company_name?: string;
          contact_email?: string;
          contact_name?: string;
          contact_phone?: string | null;
          created_at?: string;
          first_approved_at?: string | null;
          first_approved_by?: string | null;
          id?: string;
          ip_country?: string | null;
          notes?: string | null;
          product_sheet_path?: string | null;
          province?: string | null;
          reference?: string;
          review_note?: string | null;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          status?: string;
          store_url?: string | null;
          uscc?: string | null;
          website?: string | null;
          wechat?: string | null;
        };
        Relationships: [];
      };
      supplier_bank_detail_changes: {
        Row: {
          decided_at: string | null;
          decided_by: string | null;
          decision_note: string | null;
          details: NonNullable<Json>;
          id: string;
          proposed_at: string;
          proposed_by: string;
          reason: string;
          status: string;
          supplier_id: string;
        };
        ComputedFields: never;
        Insert: {
          decided_at?: string | null;
          decided_by?: string | null;
          decision_note?: string | null;
          details: NonNullable<Json>;
          id?: string;
          proposed_at?: string;
          proposed_by: string;
          reason: string;
          status?: string;
          supplier_id: string;
        };
        Update: {
          decided_at?: string | null;
          decided_by?: string | null;
          decision_note?: string | null;
          details?: NonNullable<Json>;
          id?: string;
          proposed_at?: string;
          proposed_by?: string;
          reason?: string;
          status?: string;
          supplier_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "supplier_bank_detail_changes_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "supplier_bank_detail_changes_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      supplier_contacts: {
        Row: {
          created_at: string;
          email: string | null;
          id: string;
          is_primary: boolean;
          name: string;
          phone: string | null;
          role: string | null;
          supplier_id: string;
          wechat: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          email?: string | null;
          id?: string;
          is_primary?: boolean;
          name: string;
          phone?: string | null;
          role?: string | null;
          supplier_id: string;
          wechat?: string | null;
        };
        Update: {
          created_at?: string;
          email?: string | null;
          id?: string;
          is_primary?: boolean;
          name?: string;
          phone?: string | null;
          role?: string | null;
          supplier_id?: string;
          wechat?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "supplier_contacts_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "supplier_contacts_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      supplier_name_variants: {
        Row: {
          created_at: string;
          id: string;
          is_canonical: boolean;
          seen_in: string | null;
          supplier_id: string;
          variant_address: string | null;
          variant_name: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          is_canonical?: boolean;
          seen_in?: string | null;
          supplier_id: string;
          variant_address?: string | null;
          variant_name: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          is_canonical?: boolean;
          seen_in?: string | null;
          supplier_id?: string;
          variant_address?: string | null;
          variant_name?: string;
        };
        Relationships: [
          {
            foreignKeyName: "supplier_name_variants_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "supplier_name_variants_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      supplier_product_prices: {
        Row: {
          created_at: string;
          currency: string;
          id: string;
          incoterm: string;
          is_seed: boolean;
          is_superseded: boolean;
          moq_tier_min: number;
          price_minor: number;
          product_id: string;
          supplier_id: string;
          valid_from: string;
          valid_to: string | null;
          variant_label: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          currency?: string;
          id?: string;
          incoterm: string;
          is_seed?: boolean;
          is_superseded?: boolean;
          moq_tier_min: number;
          price_minor: number;
          product_id: string;
          supplier_id: string;
          valid_from: string;
          valid_to?: string | null;
          variant_label?: string;
        };
        Update: {
          created_at?: string;
          currency?: string;
          id?: string;
          incoterm?: string;
          is_seed?: boolean;
          is_superseded?: boolean;
          moq_tier_min?: number;
          price_minor?: number;
          product_id?: string;
          supplier_id?: string;
          valid_from?: string;
          valid_to?: string | null;
          variant_label?: string;
        };
        Relationships: [
          {
            foreignKeyName: "supplier_product_prices_supplier_id_product_id_fkey";
            columns: ["supplier_id", "product_id"];
            isOneToOne: false;
            referencedRelation: "supplier_products";
            referencedColumns: ["supplier_id", "product_id"];
          },
        ];
      };
      supplier_products: {
        Row: {
          created_at: string;
          exclusive_channels: string | null;
          exclusivity_flag: string | null;
          id: string;
          is_preferred: boolean;
          is_seed: boolean;
          lead_time_days: number | null;
          moq: number | null;
          moq_notes: string | null;
          product_id: string;
          status: string;
          stock_qty: number | null;
          stock_updated_at: string | null;
          supplier_id: string;
          supplier_model: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          exclusive_channels?: string | null;
          exclusivity_flag?: string | null;
          id?: string;
          is_preferred?: boolean;
          is_seed?: boolean;
          lead_time_days?: number | null;
          moq?: number | null;
          moq_notes?: string | null;
          product_id: string;
          status?: string;
          stock_qty?: number | null;
          stock_updated_at?: string | null;
          supplier_id: string;
          supplier_model?: string | null;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          exclusive_channels?: string | null;
          exclusivity_flag?: string | null;
          id?: string;
          is_preferred?: boolean;
          is_seed?: boolean;
          lead_time_days?: number | null;
          moq?: number | null;
          moq_notes?: string | null;
          product_id?: string;
          status?: string;
          stock_qty?: number | null;
          stock_updated_at?: string | null;
          supplier_id?: string;
          supplier_model?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "supplier_products_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "supplier_products_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "supplier_products_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "supplier_products_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      supplier_switches: {
        Row: {
          ai_tools: boolean;
          listings_live: boolean;
          portal_login: boolean;
          product_upload: boolean;
          rfq_replies: boolean;
          supplier_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          ai_tools?: boolean;
          listings_live?: boolean;
          portal_login?: boolean;
          product_upload?: boolean;
          rfq_replies?: boolean;
          supplier_id: string;
          updated_at?: string;
        };
        Update: {
          ai_tools?: boolean;
          listings_live?: boolean;
          portal_login?: boolean;
          product_upload?: boolean;
          rfq_replies?: boolean;
          supplier_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "supplier_switches_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: true;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "supplier_switches_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: true;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      supplier_verifications: {
        Row: {
          created_at: string;
          doc_type: string | null;
          id: string;
          status: string | null;
          storage_path: string | null;
          supplier_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          doc_type?: string | null;
          id?: string;
          status?: string | null;
          storage_path?: string | null;
          supplier_id?: string | null;
        };
        Update: {
          created_at?: string;
          doc_type?: string | null;
          id?: string;
          status?: string | null;
          storage_path?: string | null;
          supplier_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "supplier_verifications_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "supplier_verifications_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      suppliers: {
        Row: {
          archived_at: string | null;
          city: string | null;
          code: string;
          contact_email: string | null;
          contact_name: string | null;
          contact_phone: string | null;
          country: string;
          created_at: string;
          division_id: string;
          external_id: string | null;
          handle: string | null;
          id: string;
          identity_status: string;
          is_seed: boolean;
          legal_name: string;
          main_categories: string | null;
          manufacturer_code: string | null;
          notes: string | null;
          province: string | null;
          supplier_type: string | null;
          user_id: string | null;
          verified: boolean;
        };
        ComputedFields: never;
        Insert: {
          archived_at?: string | null;
          city?: string | null;
          code: string;
          contact_email?: string | null;
          contact_name?: string | null;
          contact_phone?: string | null;
          country: string;
          created_at?: string;
          division_id?: string;
          external_id?: string | null;
          handle?: string | null;
          id?: string;
          identity_status?: string;
          is_seed?: boolean;
          legal_name: string;
          main_categories?: string | null;
          manufacturer_code?: string | null;
          notes?: string | null;
          province?: string | null;
          supplier_type?: string | null;
          user_id?: string | null;
          verified?: boolean;
        };
        Update: {
          archived_at?: string | null;
          city?: string | null;
          code?: string;
          contact_email?: string | null;
          contact_name?: string | null;
          contact_phone?: string | null;
          country?: string;
          created_at?: string;
          division_id?: string;
          external_id?: string | null;
          handle?: string | null;
          id?: string;
          identity_status?: string;
          is_seed?: boolean;
          legal_name?: string;
          main_categories?: string | null;
          manufacturer_code?: string | null;
          notes?: string | null;
          province?: string | null;
          supplier_type?: string | null;
          user_id?: string | null;
          verified?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: "suppliers_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
        ];
      };
      support_macros: {
        Row: {
          body: string;
          id: string;
          title: string;
        };
        ComputedFields: never;
        Insert: {
          body: string;
          id?: string;
          title: string;
        };
        Update: {
          body?: string;
          id?: string;
          title?: string;
        };
        Relationships: [];
      };
      tags: {
        Row: {
          created_at: string;
          id: string;
          is_seed: boolean;
          kind: string;
          name: string;
          slug: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          is_seed?: boolean;
          kind?: string;
          name: string;
          slug: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          is_seed?: boolean;
          kind?: string;
          name?: string;
          slug?: string;
        };
        Relationships: [];
      };
      terms_versions: {
        Row: {
          created_at: string;
          created_by: string | null;
          id: string;
          kind: string;
          publish_at: string | null;
          published_at: string | null;
          reviewed_by: string | null;
          sections: NonNullable<Json>;
          status: Database["public"]["Enums"]["content_status"];
          version: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          kind?: string;
          publish_at?: string | null;
          published_at?: string | null;
          reviewed_by?: string | null;
          sections?: NonNullable<Json>;
          status?: Database["public"]["Enums"]["content_status"];
          version: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          kind?: string;
          publish_at?: string | null;
          published_at?: string | null;
          reviewed_by?: string | null;
          sections?: NonNullable<Json>;
          status?: Database["public"]["Enums"]["content_status"];
          version?: string;
        };
        Relationships: [];
      };
      ticket_messages: {
        Row: {
          attachments: Json | null;
          author_id: string | null;
          body: string;
          created_at: string;
          id: string;
          internal: boolean;
          is_staff: boolean;
          org_id: string;
          ticket_id: string;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          attachments?: Json | null;
          author_id?: string | null;
          body: string;
          created_at?: string;
          id?: string;
          internal?: boolean;
          is_staff?: boolean;
          org_id: string;
          ticket_id: string;
          trace_id?: string | null;
        };
        Update: {
          attachments?: Json | null;
          author_id?: string | null;
          body?: string;
          created_at?: string;
          id?: string;
          internal?: boolean;
          is_staff?: boolean;
          org_id?: string;
          ticket_id?: string;
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "ticket_messages_ticket_id_fkey";
            columns: ["ticket_id"];
            isOneToOne: false;
            referencedRelation: "tickets";
            referencedColumns: ["id"];
          },
        ];
      };
      tickets: {
        Row: {
          assigned_to: string | null;
          category: string;
          code: string;
          created_at: string;
          created_by: string | null;
          csat: number | null;
          division_id: string | null;
          id: string;
          is_seed: boolean;
          order_id: string | null;
          org_id: string;
          priority: string;
          rfq_id: string | null;
          sla_due_at: string | null;
          status: Database["public"]["Enums"]["ticket_status"];
          store_order_id: string | null;
          subject: string;
          trace_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          assigned_to?: string | null;
          category?: string;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          csat?: number | null;
          division_id?: string | null;
          id?: string;
          is_seed?: boolean;
          order_id?: string | null;
          org_id: string;
          priority?: string;
          rfq_id?: string | null;
          sla_due_at?: string | null;
          status?: Database["public"]["Enums"]["ticket_status"];
          store_order_id?: string | null;
          subject: string;
          trace_id?: string | null;
          updated_at?: string;
        };
        Update: {
          assigned_to?: string | null;
          category?: string;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          csat?: number | null;
          division_id?: string | null;
          id?: string;
          is_seed?: boolean;
          order_id?: string | null;
          org_id?: string;
          priority?: string;
          rfq_id?: string | null;
          sla_due_at?: string | null;
          status?: Database["public"]["Enums"]["ticket_status"];
          store_order_id?: string | null;
          subject?: string;
          trace_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tickets_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tickets_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "order_factory";
            referencedColumns: ["order_id"];
          },
          {
            foreignKeyName: "tickets_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tickets_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tickets_priority_fkey";
            columns: ["priority"];
            isOneToOne: false;
            referencedRelation: "sla_policies";
            referencedColumns: ["priority"];
          },
          {
            foreignKeyName: "tickets_rfq_id_fkey";
            columns: ["rfq_id"];
            isOneToOne: false;
            referencedRelation: "rfqs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tickets_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_client_project_events: {
        Row: {
          created_at: string;
          from_stage: string | null;
          id: number;
          kind: string;
          message: string | null;
          project_id: string;
          status: string | null;
          to_stage: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          from_stage?: string | null;
          id?: never;
          kind: string;
          message?: string | null;
          project_id: string;
          status?: string | null;
          to_stage?: string | null;
        };
        Update: {
          created_at?: string;
          from_stage?: string | null;
          id?: never;
          kind?: string;
          message?: string | null;
          project_id?: string;
          status?: string | null;
          to_stage?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tk_client_project_events_from_stage_fkey";
            columns: ["from_stage"];
            isOneToOne: false;
            referencedRelation: "tk_stages";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "tk_client_project_events_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_client_project_events_to_stage_fkey";
            columns: ["to_stage"];
            isOneToOne: false;
            referencedRelation: "tk_stages";
            referencedColumns: ["code"];
          },
        ];
      };
      tk_client_project_staff: {
        Row: {
          cover_from: string | null;
          cover_id: string | null;
          cover_set_at: string | null;
          cover_to: string | null;
          created_by: string | null;
          is_seed: boolean;
          legacy_lead_id: string | null;
          owner_id: string | null;
          owner_set_at: string | null;
          project_id: string;
        };
        ComputedFields: never;
        Insert: {
          cover_from?: string | null;
          cover_id?: string | null;
          cover_set_at?: string | null;
          cover_to?: string | null;
          created_by?: string | null;
          is_seed?: boolean;
          legacy_lead_id?: string | null;
          owner_id?: string | null;
          owner_set_at?: string | null;
          project_id: string;
        };
        Update: {
          cover_from?: string | null;
          cover_id?: string | null;
          cover_set_at?: string | null;
          cover_to?: string | null;
          created_by?: string | null;
          is_seed?: boolean;
          legacy_lead_id?: string | null;
          owner_id?: string | null;
          owner_set_at?: string | null;
          project_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tk_client_project_staff_legacy_lead_id_fkey";
            columns: ["legacy_lead_id"];
            isOneToOne: true;
            referencedRelation: "turnkey_leads";
            referencedColumns: ["lead_id"];
          },
          {
            foreignKeyName: "tk_client_project_staff_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: true;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_client_project_stages: {
        Row: {
          completed_at: string | null;
          due_on: string | null;
          project_id: string;
          stage: string;
          started_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          completed_at?: string | null;
          due_on?: string | null;
          project_id: string;
          stage: string;
          started_at?: string | null;
        };
        Update: {
          completed_at?: string | null;
          due_on?: string | null;
          project_id?: string;
          stage?: string;
          started_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tk_client_project_stages_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_client_project_stages_stage_fkey";
            columns: ["stage"];
            isOneToOne: false;
            referencedRelation: "tk_stages";
            referencedColumns: ["code"];
          },
        ];
      };
      tk_client_projects: {
        Row: {
          budget_cents: number | null;
          catalogue_project_id: string | null;
          city: string | null;
          code: string;
          country: string | null;
          created_at: string;
          currency: string;
          custom_branded: boolean;
          division_id: string;
          floor_area_m2: number | null;
          id: string;
          org_id: string | null;
          plan: string | null;
          source: string;
          stage: string;
          stage_changed_at: string;
          status: string;
          status_reason: string | null;
          target_open_on: string | null;
          title: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          budget_cents?: number | null;
          catalogue_project_id?: string | null;
          city?: string | null;
          code?: string;
          country?: string | null;
          created_at?: string;
          currency?: string;
          custom_branded?: boolean;
          division_id?: string;
          floor_area_m2?: number | null;
          id?: string;
          org_id?: string | null;
          plan?: string | null;
          source?: string;
          stage?: string;
          stage_changed_at?: string;
          status?: string;
          status_reason?: string | null;
          target_open_on?: string | null;
          title: string;
          updated_at?: string;
        };
        Update: {
          budget_cents?: number | null;
          catalogue_project_id?: string | null;
          city?: string | null;
          code?: string;
          country?: string | null;
          created_at?: string;
          currency?: string;
          custom_branded?: boolean;
          division_id?: string;
          floor_area_m2?: number | null;
          id?: string;
          org_id?: string | null;
          plan?: string | null;
          source?: string;
          stage?: string;
          stage_changed_at?: string;
          status?: string;
          status_reason?: string | null;
          target_open_on?: string | null;
          title?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tk_client_projects_catalogue_project_id_fkey";
            columns: ["catalogue_project_id"];
            isOneToOne: false;
            referencedRelation: "turnkey_projects";
            referencedColumns: ["project_id"];
          },
          {
            foreignKeyName: "tk_client_projects_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_client_projects_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_client_projects_stage_fkey";
            columns: ["stage"];
            isOneToOne: false;
            referencedRelation: "tk_stages";
            referencedColumns: ["code"];
          },
        ];
      };
      tk_client_quote_line_costs: {
        Row: {
          cost_cents: number;
          factory_line_id: string | null;
          line_id: string;
          project_id: string;
          quote_id: string;
          unit_cost_cents: number;
        };
        ComputedFields: never;
        Insert: {
          cost_cents: number;
          factory_line_id?: string | null;
          line_id: string;
          project_id: string;
          quote_id: string;
          unit_cost_cents: number;
        };
        Update: {
          cost_cents?: number;
          factory_line_id?: string | null;
          line_id?: string;
          project_id?: string;
          quote_id?: string;
          unit_cost_cents?: number;
        };
        Relationships: [
          {
            foreignKeyName: "tk_client_quote_line_costs_factory_line_id_fkey";
            columns: ["factory_line_id"];
            isOneToOne: false;
            referencedRelation: "tk_factory_quote_lines";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_client_quote_line_costs_line_id_fkey";
            columns: ["line_id"];
            isOneToOne: true;
            referencedRelation: "tk_client_quote_lines";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_client_quote_line_costs_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_client_quote_line_costs_quote_id_fkey";
            columns: ["quote_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_quotes";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_client_quote_lines: {
        Row: {
          description: string;
          id: string;
          line_no: number;
          project_id: string;
          qty: number;
          quote_id: string;
          total_cents: number;
          unit_price_cents: number;
        };
        ComputedFields: never;
        Insert: {
          description: string;
          id?: string;
          line_no: number;
          project_id: string;
          qty: number;
          quote_id: string;
          total_cents: number;
          unit_price_cents: number;
        };
        Update: {
          description?: string;
          id?: string;
          line_no?: number;
          project_id?: string;
          qty?: number;
          quote_id?: string;
          total_cents?: number;
          unit_price_cents?: number;
        };
        Relationships: [
          {
            foreignKeyName: "tk_client_quote_lines_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_client_quote_lines_quote_id_fkey";
            columns: ["quote_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_quotes";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_client_quotes: {
        Row: {
          client_comment: string | null;
          created_at: string;
          created_by: string;
          currency: string;
          decided_at: string | null;
          deposit_cents: number | null;
          deposit_pct: number | null;
          document_id: string | null;
          id: string;
          message: string | null;
          project_id: string;
          sent_at: string | null;
          sent_by: string | null;
          status: string;
          total_cents: number;
          updated_at: string;
          valid_until: string | null;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          client_comment?: string | null;
          created_at?: string;
          created_by: string;
          currency?: string;
          decided_at?: string | null;
          deposit_cents?: number | null;
          deposit_pct?: number | null;
          document_id?: string | null;
          id?: string;
          message?: string | null;
          project_id: string;
          sent_at?: string | null;
          sent_by?: string | null;
          status?: string;
          total_cents?: number;
          updated_at?: string;
          valid_until?: string | null;
          version: number;
        };
        Update: {
          client_comment?: string | null;
          created_at?: string;
          created_by?: string;
          currency?: string;
          decided_at?: string | null;
          deposit_cents?: number | null;
          deposit_pct?: number | null;
          document_id?: string | null;
          id?: string;
          message?: string | null;
          project_id?: string;
          sent_at?: string | null;
          sent_by?: string | null;
          status?: string;
          total_cents?: number;
          updated_at?: string;
          valid_until?: string | null;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "tk_client_quotes_document_id_fkey";
            columns: ["document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_client_quotes_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_drawing_comments: {
        Row: {
          author_id: string | null;
          body: string;
          created_at: string;
          from_staff: boolean;
          id: number;
          kind: string;
          project_id: string;
          version_id: string;
        };
        ComputedFields: never;
        Insert: {
          author_id?: string | null;
          body: string;
          created_at?: string;
          from_staff: boolean;
          id?: never;
          kind?: string;
          project_id: string;
          version_id: string;
        };
        Update: {
          author_id?: string | null;
          body?: string;
          created_at?: string;
          from_staff?: boolean;
          id?: never;
          kind?: string;
          project_id?: string;
          version_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tk_drawing_comments_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_drawing_comments_version_id_fkey";
            columns: ["version_id"];
            isOneToOne: false;
            referencedRelation: "tk_drawing_versions";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_drawing_extra_fees: {
        Row: {
          amount_cents: number;
          base_cents: number;
          base_fee_id: string;
          created_at: string;
          currency: string;
          document_id: string;
          for_version: number;
          id: string;
          project_id: string;
          requested_on: string;
          status: string;
          waive_reason: string | null;
          waived_at: string | null;
          waived_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          base_cents: number;
          base_fee_id: string;
          created_at?: string;
          currency?: string;
          document_id: string;
          for_version: number;
          id?: string;
          project_id: string;
          requested_on: string;
          status?: string;
          waive_reason?: string | null;
          waived_at?: string | null;
          waived_by?: string | null;
        };
        Update: {
          amount_cents?: number;
          base_cents?: number;
          base_fee_id?: string;
          created_at?: string;
          currency?: string;
          document_id?: string;
          for_version?: number;
          id?: string;
          project_id?: string;
          requested_on?: string;
          status?: string;
          waive_reason?: string | null;
          waived_at?: string | null;
          waived_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tk_drawing_extra_fees_base_fee_id_fkey";
            columns: ["base_fee_id"];
            isOneToOne: false;
            referencedRelation: "tk_project_fees";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_drawing_extra_fees_document_id_fkey";
            columns: ["document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_drawing_extra_fees_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_drawing_extra_fees_requested_on_fkey";
            columns: ["requested_on"];
            isOneToOne: false;
            referencedRelation: "tk_drawing_versions";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_drawing_versions: {
        Row: {
          created_at: string;
          decided_at: string | null;
          file_name: string;
          file_path: string;
          id: string;
          message: string | null;
          mime_type: string;
          project_id: string;
          shared_at: string;
          size_bytes: number;
          status: string;
          uploaded_by: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          decided_at?: string | null;
          file_name: string;
          file_path: string;
          id?: string;
          message?: string | null;
          mime_type: string;
          project_id: string;
          shared_at?: string;
          size_bytes: number;
          status?: string;
          uploaded_by: string;
          version: number;
        };
        Update: {
          created_at?: string;
          decided_at?: string | null;
          file_name?: string;
          file_path?: string;
          id?: string;
          message?: string | null;
          mime_type?: string;
          project_id?: string;
          shared_at?: string;
          size_bytes?: number;
          status?: string;
          uploaded_by?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "tk_drawing_versions_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_factory_quote_lines: {
        Row: {
          description: string;
          factory_quote_id: string;
          id: string;
          line_no: number;
          project_id: string;
          qty: number;
          total_cost_cents: number;
          unit_cost_cents: number;
        };
        ComputedFields: never;
        Insert: {
          description: string;
          factory_quote_id: string;
          id?: string;
          line_no: number;
          project_id: string;
          qty: number;
          total_cost_cents: number;
          unit_cost_cents: number;
        };
        Update: {
          description?: string;
          factory_quote_id?: string;
          id?: string;
          line_no?: number;
          project_id?: string;
          qty?: number;
          total_cost_cents?: number;
          unit_cost_cents?: number;
        };
        Relationships: [
          {
            foreignKeyName: "tk_factory_quote_lines_factory_quote_id_fkey";
            columns: ["factory_quote_id"];
            isOneToOne: false;
            referencedRelation: "tk_factory_quotes";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_factory_quote_lines_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_factory_quotes: {
        Row: {
          created_at: string;
          created_by: string;
          currency: string;
          id: string;
          notes: string | null;
          project_id: string;
          supplier_name: string;
          supplier_ref: string | null;
          total_cost_cents: number;
          valid_until: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by: string;
          currency?: string;
          id?: string;
          notes?: string | null;
          project_id: string;
          supplier_name: string;
          supplier_ref?: string | null;
          total_cost_cents: number;
          valid_until?: string | null;
        };
        Update: {
          created_at?: string;
          created_by?: string;
          currency?: string;
          id?: string;
          notes?: string | null;
          project_id?: string;
          supplier_name?: string;
          supplier_ref?: string | null;
          total_cost_cents?: number;
          valid_until?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tk_factory_quotes_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_handover_items: {
        Row: {
          created_at: string;
          created_by: string;
          document_id: string | null;
          done_at: string | null;
          done_by: string | null;
          id: string;
          label: string;
          position: number;
          project_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by: string;
          document_id?: string | null;
          done_at?: string | null;
          done_by?: string | null;
          id?: string;
          label: string;
          position: number;
          project_id: string;
        };
        Update: {
          created_at?: string;
          created_by?: string;
          document_id?: string | null;
          done_at?: string | null;
          done_by?: string | null;
          id?: string;
          label?: string;
          position?: number;
          project_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tk_handover_items_document_id_fkey";
            columns: ["document_id"];
            isOneToOne: false;
            referencedRelation: "tk_project_documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_handover_items_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_handover_signoffs: {
        Row: {
          client_comment: string | null;
          items_count: number;
          project_id: string;
          signed_at: string;
          signed_by: string | null;
          signed_name: string;
        };
        ComputedFields: never;
        Insert: {
          client_comment?: string | null;
          items_count: number;
          project_id: string;
          signed_at?: string;
          signed_by?: string | null;
          signed_name: string;
        };
        Update: {
          client_comment?: string | null;
          items_count?: number;
          project_id?: string;
          signed_at?: string;
          signed_by?: string | null;
          signed_name?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tk_handover_signoffs_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: true;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_inspection_fees: {
        Row: {
          amount_cents: number;
          approved_at: string | null;
          approved_by: string | null;
          created_at: string;
          currency: string;
          document_id: string | null;
          effective_from: string | null;
          id: string;
          inspection_id: string;
          needs_approval: boolean;
          note: string | null;
          project_id: string;
          proposed_at: string;
          proposed_by: string;
          reject_reason: string | null;
          rejected_at: string | null;
          rejected_by: string | null;
          service_code: string;
          starting_cents: number | null;
          status: string;
          superseded_at: string | null;
          version: number;
          withdrawn_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          approved_at?: string | null;
          approved_by?: string | null;
          created_at?: string;
          currency?: string;
          document_id?: string | null;
          effective_from?: string | null;
          id?: string;
          inspection_id: string;
          needs_approval: boolean;
          note?: string | null;
          project_id: string;
          proposed_at?: string;
          proposed_by: string;
          reject_reason?: string | null;
          rejected_at?: string | null;
          rejected_by?: string | null;
          service_code: string;
          starting_cents?: number | null;
          status: string;
          superseded_at?: string | null;
          version: number;
          withdrawn_at?: string | null;
        };
        Update: {
          amount_cents?: number;
          approved_at?: string | null;
          approved_by?: string | null;
          created_at?: string;
          currency?: string;
          document_id?: string | null;
          effective_from?: string | null;
          id?: string;
          inspection_id?: string;
          needs_approval?: boolean;
          note?: string | null;
          project_id?: string;
          proposed_at?: string;
          proposed_by?: string;
          reject_reason?: string | null;
          rejected_at?: string | null;
          rejected_by?: string | null;
          service_code?: string;
          starting_cents?: number | null;
          status?: string;
          superseded_at?: string | null;
          version?: number;
          withdrawn_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tk_inspection_fees_document_id_fkey";
            columns: ["document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_inspection_fees_inspection_id_fkey";
            columns: ["inspection_id"];
            isOneToOne: false;
            referencedRelation: "tk_inspections";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_inspection_fees_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_inspection_fees_service_code_fkey";
            columns: ["service_code"];
            isOneToOne: false;
            referencedRelation: "tk_services";
            referencedColumns: ["code"];
          },
        ];
      };
      tk_inspection_items: {
        Row: {
          answer: string | null;
          answered_at: string | null;
          id: string;
          inspection_id: string;
          label: string;
          position: number;
          project_id: string;
          remark: string | null;
        };
        ComputedFields: never;
        Insert: {
          answer?: string | null;
          answered_at?: string | null;
          id?: string;
          inspection_id: string;
          label: string;
          position: number;
          project_id: string;
          remark?: string | null;
        };
        Update: {
          answer?: string | null;
          answered_at?: string | null;
          id?: string;
          inspection_id?: string;
          label?: string;
          position?: number;
          project_id?: string;
          remark?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tk_inspection_items_inspection_id_fkey";
            columns: ["inspection_id"];
            isOneToOne: false;
            referencedRelation: "tk_inspections";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_inspection_items_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_inspection_photos: {
        Row: {
          client_visible: boolean;
          created_at: string;
          file_path: string;
          id: string;
          inspection_id: string;
          item_id: string | null;
          mime_type: string;
          project_id: string;
          size_bytes: number;
          uploaded_by: string;
        };
        ComputedFields: never;
        Insert: {
          client_visible?: boolean;
          created_at?: string;
          file_path: string;
          id: string;
          inspection_id: string;
          item_id?: string | null;
          mime_type: string;
          project_id: string;
          size_bytes: number;
          uploaded_by: string;
        };
        Update: {
          client_visible?: boolean;
          created_at?: string;
          file_path?: string;
          id?: string;
          inspection_id?: string;
          item_id?: string | null;
          mime_type?: string;
          project_id?: string;
          size_bytes?: number;
          uploaded_by?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tk_inspection_photos_inspection_id_fkey";
            columns: ["inspection_id"];
            isOneToOne: false;
            referencedRelation: "tk_inspections";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_inspection_photos_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "tk_inspection_items";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_inspection_photos_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_inspection_reports: {
        Row: {
          client_summary: string | null;
          critical_defects: number;
          inspection_id: string;
          lot_size: number;
          major_defects: number;
          minor_defects: number;
          project_id: string;
          published_at: string | null;
          remarks: string | null;
          result: string;
          sample_size: number;
          signed_name: string;
          submission_id: string;
          submitted_at: string;
          submitted_by: string;
        };
        ComputedFields: never;
        Insert: {
          client_summary?: string | null;
          critical_defects: number;
          inspection_id: string;
          lot_size: number;
          major_defects: number;
          minor_defects: number;
          project_id: string;
          published_at?: string | null;
          remarks?: string | null;
          result: string;
          sample_size: number;
          signed_name: string;
          submission_id: string;
          submitted_at?: string;
          submitted_by: string;
        };
        Update: {
          client_summary?: string | null;
          critical_defects?: number;
          inspection_id?: string;
          lot_size?: number;
          major_defects?: number;
          minor_defects?: number;
          project_id?: string;
          published_at?: string | null;
          remarks?: string | null;
          result?: string;
          sample_size?: number;
          signed_name?: string;
          submission_id?: string;
          submitted_at?: string;
          submitted_by?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tk_inspection_reports_inspection_id_fkey";
            columns: ["inspection_id"];
            isOneToOne: true;
            referencedRelation: "tk_inspections";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_inspection_reports_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_inspections: {
        Row: {
          brief: string | null;
          cancel_reason: string | null;
          cancelled_at: string | null;
          created_at: string;
          created_by: string;
          factory_address: string | null;
          factory_name: string;
          id: string;
          inspector_id: string | null;
          kind: string;
          override_at: string | null;
          override_by: string | null;
          override_reason: string | null;
          phase_fee_id: string | null;
          project_id: string;
          published_at: string | null;
          published_by: string | null;
          returned_reason: string | null;
          round: number;
          scheduled_at: string | null;
          scheduled_on: string | null;
          started_at: string | null;
          status: string;
          submitted_at: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          brief?: string | null;
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          created_at?: string;
          created_by: string;
          factory_address?: string | null;
          factory_name: string;
          id?: string;
          inspector_id?: string | null;
          kind: string;
          override_at?: string | null;
          override_by?: string | null;
          override_reason?: string | null;
          phase_fee_id?: string | null;
          project_id: string;
          published_at?: string | null;
          published_by?: string | null;
          returned_reason?: string | null;
          round: number;
          scheduled_at?: string | null;
          scheduled_on?: string | null;
          started_at?: string | null;
          status?: string;
          submitted_at?: string | null;
          updated_at?: string;
        };
        Update: {
          brief?: string | null;
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          created_at?: string;
          created_by?: string;
          factory_address?: string | null;
          factory_name?: string;
          id?: string;
          inspector_id?: string | null;
          kind?: string;
          override_at?: string | null;
          override_by?: string | null;
          override_reason?: string | null;
          phase_fee_id?: string | null;
          project_id?: string;
          published_at?: string | null;
          published_by?: string | null;
          returned_reason?: string | null;
          round?: number;
          scheduled_at?: string | null;
          scheduled_on?: string | null;
          started_at?: string | null;
          status?: string;
          submitted_at?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tk_inspections_phase_fee_id_fkey";
            columns: ["phase_fee_id"];
            isOneToOne: false;
            referencedRelation: "tk_project_fees";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_inspections_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_legacy_catalogue_archive: {
        Row: {
          archived_at: string;
          previous_status: string;
          project_id: string;
        };
        ComputedFields: never;
        Insert: {
          archived_at?: string;
          previous_status: string;
          project_id: string;
        };
        Update: {
          archived_at?: string;
          previous_status?: string;
          project_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tk_legacy_catalogue_archive_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: true;
            referencedRelation: "turnkey_projects";
            referencedColumns: ["project_id"];
          },
        ];
      };
      tk_project_documents: {
        Row: {
          created_at: string;
          file_name: string;
          file_path: string;
          id: string;
          kind: string;
          mime_type: string;
          project_id: string;
          released_at: string | null;
          section: string;
          shipment_id: string | null;
          size_bytes: number;
          status: string;
          title: string;
          uploaded_by: string;
          withdraw_reason: string | null;
          withdrawn_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          file_name: string;
          file_path: string;
          id?: string;
          kind: string;
          mime_type: string;
          project_id: string;
          released_at?: string | null;
          section: string;
          shipment_id?: string | null;
          size_bytes: number;
          status?: string;
          title: string;
          uploaded_by: string;
          withdraw_reason?: string | null;
          withdrawn_at?: string | null;
        };
        Update: {
          created_at?: string;
          file_name?: string;
          file_path?: string;
          id?: string;
          kind?: string;
          mime_type?: string;
          project_id?: string;
          released_at?: string | null;
          section?: string;
          shipment_id?: string | null;
          size_bytes?: number;
          status?: string;
          title?: string;
          uploaded_by?: string;
          withdraw_reason?: string | null;
          withdrawn_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tk_project_documents_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_project_documents_shipment_id_fkey";
            columns: ["shipment_id"];
            isOneToOne: false;
            referencedRelation: "tk_shipments";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_project_fees: {
        Row: {
          amount_cents: number;
          approved_at: string | null;
          approved_by: string | null;
          created_at: string;
          currency: string;
          document_id: string | null;
          effective_from: string | null;
          id: string;
          needs_approval: boolean;
          note: string | null;
          project_id: string;
          proposed_at: string;
          proposed_by: string;
          reject_reason: string | null;
          rejected_at: string | null;
          rejected_by: string | null;
          service_code: string | null;
          stage: string;
          starting_cents: number | null;
          status: string;
          superseded_at: string | null;
          version: number;
          withdrawn_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          approved_at?: string | null;
          approved_by?: string | null;
          created_at?: string;
          currency?: string;
          document_id?: string | null;
          effective_from?: string | null;
          id?: string;
          needs_approval: boolean;
          note?: string | null;
          project_id: string;
          proposed_at?: string;
          proposed_by: string;
          reject_reason?: string | null;
          rejected_at?: string | null;
          rejected_by?: string | null;
          service_code?: string | null;
          stage: string;
          starting_cents?: number | null;
          status: string;
          superseded_at?: string | null;
          version: number;
          withdrawn_at?: string | null;
        };
        Update: {
          amount_cents?: number;
          approved_at?: string | null;
          approved_by?: string | null;
          created_at?: string;
          currency?: string;
          document_id?: string | null;
          effective_from?: string | null;
          id?: string;
          needs_approval?: boolean;
          note?: string | null;
          project_id?: string;
          proposed_at?: string;
          proposed_by?: string;
          reject_reason?: string | null;
          rejected_at?: string | null;
          rejected_by?: string | null;
          service_code?: string | null;
          stage?: string;
          starting_cents?: number | null;
          status?: string;
          superseded_at?: string | null;
          version?: number;
          withdrawn_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tk_project_fees_document_id_fkey";
            columns: ["document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_project_fees_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_project_fees_service_code_fkey";
            columns: ["service_code"];
            isOneToOne: false;
            referencedRelation: "tk_services";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "tk_project_fees_stage_fkey";
            columns: ["stage"];
            isOneToOne: false;
            referencedRelation: "tk_stages";
            referencedColumns: ["code"];
          },
        ];
      };
      tk_quote_balances: {
        Row: {
          amount_cents: number;
          created_at: string;
          currency: string;
          deposit_cents: number;
          document_id: string;
          id: string;
          issued_by: string;
          project_id: string;
          quote_id: string;
          total_cents: number;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          created_at?: string;
          currency?: string;
          deposit_cents: number;
          document_id: string;
          id?: string;
          issued_by: string;
          project_id: string;
          quote_id: string;
          total_cents: number;
        };
        Update: {
          amount_cents?: number;
          created_at?: string;
          currency?: string;
          deposit_cents?: number;
          document_id?: string;
          id?: string;
          issued_by?: string;
          project_id?: string;
          quote_id?: string;
          total_cents?: number;
        };
        Relationships: [
          {
            foreignKeyName: "tk_quote_balances_document_id_fkey";
            columns: ["document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_quote_balances_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_quote_balances_quote_id_fkey";
            columns: ["quote_id"];
            isOneToOne: true;
            referencedRelation: "tk_client_quotes";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_services: {
        Row: {
          active: boolean;
          approx: boolean;
          code: string;
          currency: string;
          extra_traveller_day_cents: number | null;
          from_cents: number;
          group_code: string;
          included_travellers: number | null;
          name: string;
          photo_path: string | null;
          rule_text: string | null;
          sort: number;
          unit: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          approx?: boolean;
          code: string;
          currency?: string;
          extra_traveller_day_cents?: number | null;
          from_cents: number;
          group_code: string;
          included_travellers?: number | null;
          name: string;
          photo_path?: string | null;
          rule_text?: string | null;
          sort?: number;
          unit: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          active?: boolean;
          approx?: boolean;
          code?: string;
          currency?: string;
          extra_traveller_day_cents?: number | null;
          from_cents?: number;
          group_code?: string;
          included_travellers?: number | null;
          name?: string;
          photo_path?: string | null;
          rule_text?: string | null;
          sort?: number;
          unit?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      tk_shipment_events: {
        Row: {
          created_at: string;
          created_by: string;
          description: string;
          happened_at: string;
          id: number;
          location: string | null;
          project_id: string;
          shipment_id: string;
          status_to: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by: string;
          description: string;
          happened_at: string;
          id?: never;
          location?: string | null;
          project_id: string;
          shipment_id: string;
          status_to?: string | null;
        };
        Update: {
          created_at?: string;
          created_by?: string;
          description?: string;
          happened_at?: string;
          id?: never;
          location?: string | null;
          project_id?: string;
          shipment_id?: string;
          status_to?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tk_shipment_events_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_shipment_events_shipment_id_fkey";
            columns: ["shipment_id"];
            isOneToOne: false;
            referencedRelation: "tk_shipments";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_shipments: {
        Row: {
          booking_ref: string | null;
          cancel_reason: string | null;
          cancelled_at: string | null;
          carrier: string;
          container_no: string | null;
          created_at: string;
          created_by: string;
          delivered_at: string | null;
          destination: string | null;
          eta: string | null;
          etd: string | null;
          id: string;
          mode: string;
          origin: string | null;
          project_id: string;
          seq: number;
          staff_note: string | null;
          status: string;
          tracking_no: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          booking_ref?: string | null;
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          carrier: string;
          container_no?: string | null;
          created_at?: string;
          created_by: string;
          delivered_at?: string | null;
          destination?: string | null;
          eta?: string | null;
          etd?: string | null;
          id?: string;
          mode: string;
          origin?: string | null;
          project_id: string;
          seq: number;
          staff_note?: string | null;
          status?: string;
          tracking_no?: string | null;
          updated_at?: string;
        };
        Update: {
          booking_ref?: string | null;
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          carrier?: string;
          container_no?: string | null;
          created_at?: string;
          created_by?: string;
          delivered_at?: string | null;
          destination?: string | null;
          eta?: string | null;
          etd?: string | null;
          id?: string;
          mode?: string;
          origin?: string | null;
          project_id?: string;
          seq?: number;
          staff_note?: string | null;
          status?: string;
          tracking_no?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tk_shipments_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_stage_fee_rules: {
        Row: {
          default_service_code: string | null;
          gated: boolean;
          stage: string;
        };
        ComputedFields: never;
        Insert: {
          default_service_code?: string | null;
          gated: boolean;
          stage: string;
        };
        Update: {
          default_service_code?: string | null;
          gated?: boolean;
          stage?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tk_stage_fee_rules_default_service_code_fkey";
            columns: ["default_service_code"];
            isOneToOne: false;
            referencedRelation: "tk_services";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "tk_stage_fee_rules_stage_fkey";
            columns: ["stage"];
            isOneToOne: true;
            referencedRelation: "tk_stages";
            referencedColumns: ["code"];
          },
        ];
      };
      tk_stages: {
        Row: {
          client_text: string;
          code: string;
          name: string;
          paid: boolean;
          seq: number;
        };
        ComputedFields: never;
        Insert: {
          client_text: string;
          code: string;
          name: string;
          paid: boolean;
          seq: number;
        };
        Update: {
          client_text?: string;
          code?: string;
          name?: string;
          paid?: boolean;
          seq?: number;
        };
        Relationships: [];
      };
      tk_trip_fees: {
        Row: {
          amount_cents: number;
          approved_at: string | null;
          approved_by: string | null;
          created_at: string;
          currency: string;
          document_id: string | null;
          effective_from: string | null;
          id: string;
          needs_approval: boolean;
          note: string | null;
          project_id: string;
          proposed_at: string;
          proposed_by: string;
          reject_reason: string | null;
          rejected_at: string | null;
          rejected_by: string | null;
          starting_cents: number;
          status: string;
          superseded_at: string | null;
          trip_id: string;
          version: number;
          withdrawn_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          approved_at?: string | null;
          approved_by?: string | null;
          created_at?: string;
          currency?: string;
          document_id?: string | null;
          effective_from?: string | null;
          id?: string;
          needs_approval: boolean;
          note?: string | null;
          project_id: string;
          proposed_at?: string;
          proposed_by: string;
          reject_reason?: string | null;
          rejected_at?: string | null;
          rejected_by?: string | null;
          starting_cents: number;
          status: string;
          superseded_at?: string | null;
          trip_id: string;
          version: number;
          withdrawn_at?: string | null;
        };
        Update: {
          amount_cents?: number;
          approved_at?: string | null;
          approved_by?: string | null;
          created_at?: string;
          currency?: string;
          document_id?: string | null;
          effective_from?: string | null;
          id?: string;
          needs_approval?: boolean;
          note?: string | null;
          project_id?: string;
          proposed_at?: string;
          proposed_by?: string;
          reject_reason?: string | null;
          rejected_at?: string | null;
          rejected_by?: string | null;
          starting_cents?: number;
          status?: string;
          superseded_at?: string | null;
          trip_id?: string;
          version?: number;
          withdrawn_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tk_trip_fees_document_id_fkey";
            columns: ["document_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_trip_fees_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_trip_fees_trip_id_fkey";
            columns: ["trip_id"];
            isOneToOne: false;
            referencedRelation: "tk_trips";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_trip_travellers: {
        Row: {
          created_at: string;
          file_path: string;
          full_name: string;
          id: string;
          mime_type: string;
          position: number;
          project_id: string;
          size_bytes: number;
          trip_id: string;
          uploaded_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          file_path: string;
          full_name: string;
          id: string;
          mime_type: string;
          position: number;
          project_id: string;
          size_bytes: number;
          trip_id: string;
          uploaded_by?: string | null;
        };
        Update: {
          created_at?: string;
          file_path?: string;
          full_name?: string;
          id?: string;
          mime_type?: string;
          position?: number;
          project_id?: string;
          size_bytes?: number;
          trip_id?: string;
          uploaded_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tk_trip_travellers_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tk_trip_travellers_trip_id_fkey";
            columns: ["trip_id"];
            isOneToOne: false;
            referencedRelation: "tk_trips";
            referencedColumns: ["id"];
          },
        ];
      };
      tk_trips: {
        Row: {
          airport_pickup_cents: number;
          airport_pickups: number;
          cancel_reason: string | null;
          cancelled_at: string | null;
          car_day_cents: number;
          car_days: number;
          client_message: string | null;
          completed_at: string | null;
          confirmed_at: string | null;
          confirmed_by: string | null;
          created_at: string;
          day_cents: number;
          days: number;
          end_on: string;
          extra_traveller_day_cents: number;
          guide_name: string | null;
          hotel_help: boolean;
          hotel_help_cents: number;
          id: string;
          included_travellers: number;
          itinerary: string | null;
          list_cents: number;
          project_id: string;
          requested_by: string | null;
          seq: number;
          staff_notes: string | null;
          start_on: string;
          status: string;
          travellers: number;
          trip_report: string | null;
          updated_at: string;
          visa_letter_cents: number;
          visa_letters: number;
        };
        ComputedFields: never;
        Insert: {
          airport_pickup_cents: number;
          airport_pickups?: number;
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          car_day_cents: number;
          car_days?: number;
          client_message?: string | null;
          completed_at?: string | null;
          confirmed_at?: string | null;
          confirmed_by?: string | null;
          created_at?: string;
          day_cents: number;
          days: number;
          end_on: string;
          extra_traveller_day_cents: number;
          guide_name?: string | null;
          hotel_help?: boolean;
          hotel_help_cents: number;
          id?: string;
          included_travellers: number;
          itinerary?: string | null;
          list_cents: number;
          project_id: string;
          requested_by?: string | null;
          seq: number;
          staff_notes?: string | null;
          start_on: string;
          status?: string;
          travellers: number;
          trip_report?: string | null;
          updated_at?: string;
          visa_letter_cents: number;
          visa_letters?: number;
        };
        Update: {
          airport_pickup_cents?: number;
          airport_pickups?: number;
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          car_day_cents?: number;
          car_days?: number;
          client_message?: string | null;
          completed_at?: string | null;
          confirmed_at?: string | null;
          confirmed_by?: string | null;
          created_at?: string;
          day_cents?: number;
          days?: number;
          end_on?: string;
          extra_traveller_day_cents?: number;
          guide_name?: string | null;
          hotel_help?: boolean;
          hotel_help_cents?: number;
          id?: string;
          included_travellers?: number;
          itinerary?: string | null;
          list_cents?: number;
          project_id?: string;
          requested_by?: string | null;
          seq?: number;
          staff_notes?: string | null;
          start_on?: string;
          status?: string;
          travellers?: number;
          trip_report?: string | null;
          updated_at?: string;
          visa_letter_cents?: number;
          visa_letters?: number;
        };
        Relationships: [
          {
            foreignKeyName: "tk_trips_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "tk_client_projects";
            referencedColumns: ["id"];
          },
        ];
      };
      tracking_events: {
        Row: {
          description: string | null;
          id: string;
          location: string | null;
          occurred_at: string;
          org_id: string;
          provider_event_id: string | null;
          shipment_id: string;
          status: string;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          description?: string | null;
          id?: string;
          location?: string | null;
          occurred_at?: string;
          org_id: string;
          provider_event_id?: string | null;
          shipment_id: string;
          status: string;
          trace_id?: string | null;
        };
        Update: {
          description?: string | null;
          id?: string;
          location?: string | null;
          occurred_at?: string;
          org_id?: string;
          provider_event_id?: string | null;
          shipment_id?: string;
          status?: string;
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "tracking_events_shipment_id_fkey";
            columns: ["shipment_id"];
            isOneToOne: false;
            referencedRelation: "shipments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tracking_events_shipment_id_fkey";
            columns: ["shipment_id"];
            isOneToOne: false;
            referencedRelation: "warehouse_shipments";
            referencedColumns: ["id"];
          },
        ];
      };
      turnkey_atlas_signals: {
        Row: {
          country_from: string | null;
          event: string;
          hub_id: string | null;
          id: string;
          project_id: string | null;
          ts: string;
        };
        ComputedFields: never;
        Insert: {
          country_from?: string | null;
          event: string;
          hub_id?: string | null;
          id?: string;
          project_id?: string | null;
          ts?: string;
        };
        Update: {
          country_from?: string | null;
          event?: string;
          hub_id?: string | null;
          id?: string;
          project_id?: string | null;
          ts?: string;
        };
        Relationships: [
          {
            foreignKeyName: "turnkey_atlas_signals_hub_id_fkey";
            columns: ["hub_id"];
            isOneToOne: false;
            referencedRelation: "turnkey_hubs";
            referencedColumns: ["hub_id"];
          },
          {
            foreignKeyName: "turnkey_atlas_signals_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "turnkey_projects";
            referencedColumns: ["project_id"];
          },
        ];
      };
      turnkey_equipment: {
        Row: {
          budget_usd: number | null;
          group_label: string | null;
          line_id: string;
          name: string;
          notes: string | null;
          package_id: string;
          quantity: number;
          sort_order: number;
          spec_md: string | null;
          supplier_hint: string | null;
          supplier_id: string | null;
          unit: string | null;
        };
        ComputedFields: never;
        Insert: {
          budget_usd?: number | null;
          group_label?: string | null;
          line_id?: string;
          name: string;
          notes?: string | null;
          package_id: string;
          quantity?: number;
          sort_order?: number;
          spec_md?: string | null;
          supplier_hint?: string | null;
          supplier_id?: string | null;
          unit?: string | null;
        };
        Update: {
          budget_usd?: number | null;
          group_label?: string | null;
          line_id?: string;
          name?: string;
          notes?: string | null;
          package_id?: string;
          quantity?: number;
          sort_order?: number;
          spec_md?: string | null;
          supplier_hint?: string | null;
          supplier_id?: string | null;
          unit?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "turnkey_equipment_package_id_fkey";
            columns: ["package_id"];
            isOneToOne: false;
            referencedRelation: "turnkey_packages";
            referencedColumns: ["package_id"];
          },
          {
            foreignKeyName: "turnkey_equipment_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "public_suppliers";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "turnkey_equipment_supplier_id_fkey";
            columns: ["supplier_id"];
            isOneToOne: false;
            referencedRelation: "suppliers";
            referencedColumns: ["id"];
          },
        ];
      };
      turnkey_hubs: {
        Row: {
          country: string;
          created_at: string;
          hub_id: string;
          known_for: string | null;
          lat: number | null;
          lng: number | null;
          name: string;
          province: string | null;
          sort_rank: number;
        };
        ComputedFields: never;
        Insert: {
          country?: string;
          created_at?: string;
          hub_id: string;
          known_for?: string | null;
          lat?: number | null;
          lng?: number | null;
          name: string;
          province?: string | null;
          sort_rank?: number;
        };
        Update: {
          country?: string;
          created_at?: string;
          hub_id?: string;
          known_for?: string | null;
          lat?: number | null;
          lng?: number | null;
          name?: string;
          province?: string | null;
          sort_rank?: number;
        };
        Relationships: [];
      };
      turnkey_leads: {
        Row: {
          assigned_at: string | null;
          assigned_to: string | null;
          buyer_user_id: string | null;
          company_name: string;
          contact_name: string;
          country: string;
          created_at: string;
          delivery_place: string | null;
          division_id: string;
          email: string;
          floor_plan_storage_path: string | null;
          is_seed: boolean;
          kind: string;
          lead_id: string;
          message: string | null;
          org_id: string | null;
          package_id: string | null;
          phone: string | null;
          preferred_delivery_term: string | null;
          project_id: string;
          reference: string;
          region: string | null;
          rfq_id: string | null;
          source: string;
          status: string;
          target_open_date: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          assigned_at?: string | null;
          assigned_to?: string | null;
          buyer_user_id?: string | null;
          company_name: string;
          contact_name: string;
          country: string;
          created_at?: string;
          delivery_place?: string | null;
          division_id: string;
          email: string;
          floor_plan_storage_path?: string | null;
          is_seed?: boolean;
          kind: string;
          lead_id?: string;
          message?: string | null;
          org_id?: string | null;
          package_id?: string | null;
          phone?: string | null;
          preferred_delivery_term?: string | null;
          project_id: string;
          reference?: string;
          region?: string | null;
          rfq_id?: string | null;
          source?: string;
          status?: string;
          target_open_date?: string | null;
          updated_at?: string;
        };
        Update: {
          assigned_at?: string | null;
          assigned_to?: string | null;
          buyer_user_id?: string | null;
          company_name?: string;
          contact_name?: string;
          country?: string;
          created_at?: string;
          delivery_place?: string | null;
          division_id?: string;
          email?: string;
          floor_plan_storage_path?: string | null;
          is_seed?: boolean;
          kind?: string;
          lead_id?: string;
          message?: string | null;
          org_id?: string | null;
          package_id?: string | null;
          phone?: string | null;
          preferred_delivery_term?: string | null;
          project_id?: string;
          reference?: string;
          region?: string | null;
          rfq_id?: string | null;
          source?: string;
          status?: string;
          target_open_date?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "turnkey_leads_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "turnkey_leads_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "turnkey_leads_package_id_fkey";
            columns: ["package_id"];
            isOneToOne: false;
            referencedRelation: "turnkey_packages";
            referencedColumns: ["package_id"];
          },
          {
            foreignKeyName: "turnkey_leads_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "turnkey_projects";
            referencedColumns: ["project_id"];
          },
          {
            foreignKeyName: "turnkey_leads_rfq_id_fkey";
            columns: ["rfq_id"];
            isOneToOne: false;
            referencedRelation: "rfqs";
            referencedColumns: ["id"];
          },
        ];
      };
      turnkey_packages: {
        Row: {
          capacity_label: string | null;
          container_label: string | null;
          created_at: string;
          is_active: boolean;
          items_count: number | null;
          lead_time_days: number | null;
          monthly_revenue_high: number | null;
          monthly_revenue_low: number | null;
          package_id: string;
          payback_months_high: number | null;
          payback_months_low: number | null;
          project_id: string;
          space_label: string | null;
          starting_budget_notes: string | null;
          starting_budget_usd: number | null;
          summary_md: string | null;
          tier_label: string | null;
          tier_name: string;
          tier_rank: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          capacity_label?: string | null;
          container_label?: string | null;
          created_at?: string;
          is_active?: boolean;
          items_count?: number | null;
          lead_time_days?: number | null;
          monthly_revenue_high?: number | null;
          monthly_revenue_low?: number | null;
          package_id?: string;
          payback_months_high?: number | null;
          payback_months_low?: number | null;
          project_id: string;
          space_label?: string | null;
          starting_budget_notes?: string | null;
          starting_budget_usd?: number | null;
          summary_md?: string | null;
          tier_label?: string | null;
          tier_name: string;
          tier_rank: number;
          updated_at?: string;
        };
        Update: {
          capacity_label?: string | null;
          container_label?: string | null;
          created_at?: string;
          is_active?: boolean;
          items_count?: number | null;
          lead_time_days?: number | null;
          monthly_revenue_high?: number | null;
          monthly_revenue_low?: number | null;
          package_id?: string;
          payback_months_high?: number | null;
          payback_months_low?: number | null;
          project_id?: string;
          space_label?: string | null;
          starting_budget_notes?: string | null;
          starting_budget_usd?: number | null;
          summary_md?: string | null;
          tier_label?: string | null;
          tier_name?: string;
          tier_rank?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "turnkey_packages_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "turnkey_projects";
            referencedColumns: ["project_id"];
          },
        ];
      };
      turnkey_project_sources: {
        Row: {
          description: string | null;
          project_id: string;
          region_label: string;
          sort_order: number;
          title: string;
        };
        ComputedFields: never;
        Insert: {
          description?: string | null;
          project_id: string;
          region_label: string;
          sort_order?: number;
          title: string;
        };
        Update: {
          description?: string | null;
          project_id?: string;
          region_label?: string;
          sort_order?: number;
          title?: string;
        };
        Relationships: [
          {
            foreignKeyName: "turnkey_project_sources_project_id_fkey";
            columns: ["project_id"];
            isOneToOne: false;
            referencedRelation: "turnkey_projects";
            referencedColumns: ["project_id"];
          },
        ];
      };
      turnkey_projects: {
        Row: {
          best_markets: string[];
          budget_unit: string | null;
          category: string;
          created_at: string;
          division_id: string;
          earn: NonNullable<Json>;
          factory_hub_ids: string[];
          floor_area_m2: number | null;
          four_tests: NonNullable<Json>;
          hero_image_alt: string | null;
          hero_image_path: string | null;
          highlights: string[];
          hub_label: string | null;
          is_seed: boolean;
          is_starter_pick: boolean;
          lead_time_days: number | null;
          overview_md: string | null;
          project_id: string;
          seo_description: string | null;
          seo_title: string | null;
          short_reason: string | null;
          sort_rank: number;
          starter_rank: number | null;
          starting_budget_usd: number | null;
          status: string;
          title: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          best_markets?: string[];
          budget_unit?: string | null;
          category: string;
          created_at?: string;
          division_id: string;
          earn?: NonNullable<Json>;
          factory_hub_ids?: string[];
          floor_area_m2?: number | null;
          four_tests?: NonNullable<Json>;
          hero_image_alt?: string | null;
          hero_image_path?: string | null;
          highlights?: string[];
          hub_label?: string | null;
          is_seed?: boolean;
          is_starter_pick?: boolean;
          lead_time_days?: number | null;
          overview_md?: string | null;
          project_id: string;
          seo_description?: string | null;
          seo_title?: string | null;
          short_reason?: string | null;
          sort_rank?: number;
          starter_rank?: number | null;
          starting_budget_usd?: number | null;
          status?: string;
          title: string;
          updated_at?: string;
        };
        Update: {
          best_markets?: string[];
          budget_unit?: string | null;
          category?: string;
          created_at?: string;
          division_id?: string;
          earn?: NonNullable<Json>;
          factory_hub_ids?: string[];
          floor_area_m2?: number | null;
          four_tests?: NonNullable<Json>;
          hero_image_alt?: string | null;
          hero_image_path?: string | null;
          highlights?: string[];
          hub_label?: string | null;
          is_seed?: boolean;
          is_starter_pick?: boolean;
          lead_time_days?: number | null;
          overview_md?: string | null;
          project_id?: string;
          seo_description?: string | null;
          seo_title?: string | null;
          short_reason?: string | null;
          sort_rank?: number;
          starter_rank?: number | null;
          starting_budget_usd?: number | null;
          status?: string;
          title?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "turnkey_projects_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
        ];
      };
      ui_prefs: {
        Row: {
          density_override: string | null;
          extra: NonNullable<Json>;
          groups_collapsed: NonNullable<Json>;
          sidebar_collapsed: boolean;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          density_override?: string | null;
          extra?: NonNullable<Json>;
          groups_collapsed?: NonNullable<Json>;
          sidebar_collapsed?: boolean;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          density_override?: string | null;
          extra?: NonNullable<Json>;
          groups_collapsed?: NonNullable<Json>;
          sidebar_collapsed?: boolean;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      user_roles: {
        Row: {
          created_at: string;
          created_by: string | null;
          role_code: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          role_code: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          role_code?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "user_roles_role_code_fkey";
            columns: ["role_code"];
            isOneToOne: false;
            referencedRelation: "roles";
            referencedColumns: ["code"];
          },
        ];
      };
      w7_legacy_stock_moves: {
        Row: {
          in_movement_id: string;
          item_id: string;
          lot_id: string | null;
          moved_at: string;
          out_movement_id: string;
          qty: number;
        };
        ComputedFields: never;
        Insert: {
          in_movement_id: string;
          item_id: string;
          lot_id?: string | null;
          moved_at?: string;
          out_movement_id: string;
          qty: number;
        };
        Update: {
          in_movement_id?: string;
          item_id?: string;
          lot_id?: string | null;
          moved_at?: string;
          out_movement_id?: string;
          qty?: number;
        };
        Relationships: [
          {
            foreignKeyName: "w7_legacy_stock_moves_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: true;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "w7_legacy_stock_moves_lot_id_fkey";
            columns: ["lot_id"];
            isOneToOne: false;
            referencedRelation: "wh_lots";
            referencedColumns: ["id"];
          },
        ];
      };
      w7_retire_backup: {
        Row: {
          data: NonNullable<Json>;
          kind: string;
          ref: string;
          removed_at: string;
        };
        ComputedFields: never;
        Insert: {
          data: NonNullable<Json>;
          kind: string;
          ref: string;
          removed_at?: string;
        };
        Update: {
          data?: NonNullable<Json>;
          kind?: string;
          ref?: string;
          removed_at?: string;
        };
        Relationships: [];
      };
      wallet_credit_limits: {
        Row: {
          currency: string;
          limit_minor: number;
          note: string | null;
          org_id: string;
          set_at: string;
          set_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          currency: string;
          limit_minor: number;
          note?: string | null;
          org_id: string;
          set_at?: string;
          set_by?: string | null;
        };
        Update: {
          currency?: string;
          limit_minor?: number;
          note?: string | null;
          org_id?: string;
          set_at?: string;
          set_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "wallet_credit_limits_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: true;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      wallet_holds: {
        Row: {
          amount_cents: number;
          captured_cents: number;
          closed_at: string | null;
          created_at: string;
          created_by: string | null;
          currency: string;
          division_id: string;
          expires_at: string | null;
          id: string;
          org_id: string;
          ref_id: string;
          ref_type: string;
          refunded_cents: number;
          service: string;
          status: string;
          stream: string | null;
          division_of_wallet_hold: string | null;
        };
        ComputedFields: "division_of_wallet_hold";
        Insert: {
          amount_cents: number;
          captured_cents?: number;
          closed_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          division_id: string;
          expires_at?: string | null;
          id?: string;
          org_id: string;
          ref_id: string;
          ref_type: string;
          refunded_cents?: number;
          service: string;
          status?: string;
          stream?: string | null;
        };
        Update: {
          amount_cents?: number;
          captured_cents?: number;
          closed_at?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          division_id?: string;
          expires_at?: string | null;
          id?: string;
          org_id?: string;
          ref_id?: string;
          ref_type?: string;
          refunded_cents?: number;
          service?: string;
          status?: string;
          stream?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "wallet_holds_division_fk";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wallet_holds_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      wallet_topups: {
        Row: {
          amount_cents: number;
          amount_received_cents: number | null;
          bank_ref: string | null;
          confirmed_at: string | null;
          confirmed_by: string | null;
          created_at: string;
          created_by: string | null;
          currency: string;
          id: string;
          is_seed: boolean;
          method: string;
          org_id: string;
          payment_id: string | null;
          receipt_id: string | null;
          received_note: string | null;
          received_reason: string | null;
          received_reason_text: string | null;
          reference: string | null;
          reject_reason: string | null;
          slip_path: string | null;
          status: Database["public"]["Enums"]["topup_status"];
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          amount_received_cents?: number | null;
          bank_ref?: string | null;
          confirmed_at?: string | null;
          confirmed_by?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          id?: string;
          is_seed?: boolean;
          method?: string;
          org_id: string;
          payment_id?: string | null;
          receipt_id?: string | null;
          received_note?: string | null;
          received_reason?: string | null;
          received_reason_text?: string | null;
          reference?: string | null;
          reject_reason?: string | null;
          slip_path?: string | null;
          status?: Database["public"]["Enums"]["topup_status"];
          trace_id?: string | null;
        };
        Update: {
          amount_cents?: number;
          amount_received_cents?: number | null;
          bank_ref?: string | null;
          confirmed_at?: string | null;
          confirmed_by?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          id?: string;
          is_seed?: boolean;
          method?: string;
          org_id?: string;
          payment_id?: string | null;
          receipt_id?: string | null;
          received_note?: string | null;
          received_reason?: string | null;
          received_reason_text?: string | null;
          reference?: string | null;
          reject_reason?: string | null;
          slip_path?: string | null;
          status?: Database["public"]["Enums"]["topup_status"];
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "wallet_topups_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wallet_topups_payment_id_fkey";
            columns: ["payment_id"];
            isOneToOne: false;
            referencedRelation: "payments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wallet_topups_receipt_id_fkey";
            columns: ["receipt_id"];
            isOneToOne: false;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
        ];
      };
      wallet_withdrawals: {
        Row: {
          amount_cents: number;
          bank_details: Json | null;
          created_at: string;
          created_by: string | null;
          currency: string;
          id: string;
          org_id: string;
          status: Database["public"]["Enums"]["withdrawal_status"];
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          bank_details?: Json | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          id?: string;
          org_id: string;
          status?: Database["public"]["Enums"]["withdrawal_status"];
        };
        Update: {
          amount_cents?: number;
          bank_details?: Json | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          id?: string;
          org_id?: string;
          status?: Database["public"]["Enums"]["withdrawal_status"];
        };
        Relationships: [
          {
            foreignKeyName: "wallet_withdrawals_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      warehouse_staff: {
        Row: {
          added_by: string | null;
          created_at: string;
          role: string;
          suspend_reason: string | null;
          suspended_at: string | null;
          suspended_by: string | null;
          updated_at: string;
          user_id: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          added_by?: string | null;
          created_at?: string;
          role: string;
          suspend_reason?: string | null;
          suspended_at?: string | null;
          suspended_by?: string | null;
          updated_at?: string;
          user_id: string;
          warehouse_code: string;
        };
        Update: {
          added_by?: string | null;
          created_at?: string;
          role?: string;
          suspend_reason?: string | null;
          suspended_at?: string | null;
          suspended_by?: string | null;
          updated_at?: string;
          user_id?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "warehouse_staff_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      warehouse_stock: {
        Row: {
          division_id: string;
          item_id: string;
          on_hand_qty: number;
          reserved_qty: number;
          updated_at: string;
          warehouse_id: string;
        };
        ComputedFields: never;
        Insert: {
          division_id?: string;
          item_id: string;
          on_hand_qty?: number;
          reserved_qty?: number;
          updated_at?: string;
          warehouse_id?: string;
        };
        Update: {
          division_id?: string;
          item_id?: string;
          on_hand_qty?: number;
          reserved_qty?: number;
          updated_at?: string;
          warehouse_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "warehouse_stock_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "warehouse_stock_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "warehouse_stock_warehouse_fk";
            columns: ["warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      warehouse_stock_movements: {
        Row: {
          actor_id: string | null;
          created_at: string;
          division_id: string;
          id: string;
          item_id: string;
          kind: string;
          on_hand_delta: number;
          qty: number;
          reason: string;
          reserved_delta: number;
          store_order_id: string | null;
          warehouse_id: string;
          wh_order_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          created_at?: string;
          division_id?: string;
          id?: string;
          item_id: string;
          kind: string;
          on_hand_delta: number;
          qty: number;
          reason: string;
          reserved_delta: number;
          store_order_id?: string | null;
          warehouse_id?: string;
          wh_order_id?: string | null;
        };
        Update: {
          actor_id?: string | null;
          created_at?: string;
          division_id?: string;
          id?: string;
          item_id?: string;
          kind?: string;
          on_hand_delta?: number;
          qty?: number;
          reason?: string;
          reserved_delta?: number;
          store_order_id?: string | null;
          warehouse_id?: string;
          wh_order_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "warehouse_stock_movements_division_id_fkey";
            columns: ["division_id"];
            isOneToOne: false;
            referencedRelation: "divisions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "warehouse_stock_movements_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "warehouse_stock_movements_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "warehouse_stock_movements_warehouse_fk";
            columns: ["warehouse_id"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "warehouse_stock_movements_warehouse_id_item_id_fkey";
            columns: ["warehouse_id", "item_id"];
            isOneToOne: false;
            referencedRelation: "warehouse_stock";
            referencedColumns: ["warehouse_id", "item_id"];
          },
        ];
      };
      warehouses: {
        Row: {
          address: string | null;
          city: string;
          code: string;
          country: string;
          created_at: string;
          email: string | null;
          hours: string | null;
          is_default: boolean;
          name: string;
          phone: string | null;
          province: string | null;
          status: string;
          timezone: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          address?: string | null;
          city: string;
          code: string;
          country?: string;
          created_at?: string;
          email?: string | null;
          hours?: string | null;
          is_default?: boolean;
          name: string;
          phone?: string | null;
          province?: string | null;
          status?: string;
          timezone?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          address?: string | null;
          city?: string;
          code?: string;
          country?: string;
          created_at?: string;
          email?: string | null;
          hours?: string | null;
          is_default?: boolean;
          name?: string;
          phone?: string | null;
          province?: string | null;
          status?: string;
          timezone?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      webhook_deliveries: {
        Row: {
          attempts: number | null;
          created_at: string;
          delivered_at: string | null;
          endpoint_id: string | null;
          event_type: string | null;
          id: string;
          org_id: string | null;
          payload: Json | null;
          response_status: number | null;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          attempts?: number | null;
          created_at?: string;
          delivered_at?: string | null;
          endpoint_id?: string | null;
          event_type?: string | null;
          id?: string;
          org_id?: string | null;
          payload?: Json | null;
          response_status?: number | null;
          trace_id?: string | null;
        };
        Update: {
          attempts?: number | null;
          created_at?: string;
          delivered_at?: string | null;
          endpoint_id?: string | null;
          event_type?: string | null;
          id?: string;
          org_id?: string | null;
          payload?: Json | null;
          response_status?: number | null;
          trace_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "webhook_deliveries_endpoint_id_fkey";
            columns: ["endpoint_id"];
            isOneToOne: false;
            referencedRelation: "webhook_endpoints";
            referencedColumns: ["id"];
          },
        ];
      };
      webhook_endpoints: {
        Row: {
          active: boolean;
          created_at: string;
          events: string[];
          id: string;
          org_id: string;
          secret: string;
          url: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          created_at?: string;
          events?: string[];
          id?: string;
          org_id: string;
          secret?: string;
          url: string;
        };
        Update: {
          active?: boolean;
          created_at?: string;
          events?: string[];
          id?: string;
          org_id?: string;
          secret?: string;
          url?: string;
        };
        Relationships: [
          {
            foreignKeyName: "webhook_endpoints_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      webhook_inbox: {
        Row: {
          attempts: number;
          error: string | null;
          external_event_id: string;
          id: string;
          payload: Json | null;
          processed_at: string | null;
          received_at: string;
          signature_ok: boolean;
          source: string;
          store_connection_id: string | null;
          topic: string | null;
        };
        ComputedFields: never;
        Insert: {
          attempts?: number;
          error?: string | null;
          external_event_id: string;
          id?: string;
          payload?: Json | null;
          processed_at?: string | null;
          received_at?: string;
          signature_ok: boolean;
          source: string;
          store_connection_id?: string | null;
          topic?: string | null;
        };
        Update: {
          attempts?: number;
          error?: string | null;
          external_event_id?: string;
          id?: string;
          payload?: Json | null;
          processed_at?: string | null;
          received_at?: string;
          signature_ok?: boolean;
          source?: string;
          store_connection_id?: string | null;
          topic?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "webhook_inbox_store_connection_id_fkey";
            columns: ["store_connection_id"];
            isOneToOne: false;
            referencedRelation: "store_connections";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_applications: {
        Row: {
          channels: string[];
          check_dangerous_goods: boolean;
          check_documents: boolean;
          check_terms_sent: boolean;
          code: string;
          company: string;
          contact_name: string;
          country: string | null;
          created_at: string;
          decided_at: string | null;
          decline_reason: string | null;
          email: string;
          has_batteries: boolean;
          has_liquids: boolean;
          id: string;
          orders_band: string;
          org_id: string | null;
          phone: string | null;
          plan_code: string | null;
          preferred_warehouse: string | null;
          reviewed_by: string | null;
          sells: string;
          status: string;
          stock_route: string;
          submitted_by: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          channels?: string[];
          check_dangerous_goods?: boolean;
          check_documents?: boolean;
          check_terms_sent?: boolean;
          code?: string;
          company: string;
          contact_name: string;
          country?: string | null;
          created_at?: string;
          decided_at?: string | null;
          decline_reason?: string | null;
          email: string;
          has_batteries?: boolean;
          has_liquids?: boolean;
          id?: string;
          orders_band: string;
          org_id?: string | null;
          phone?: string | null;
          plan_code?: string | null;
          preferred_warehouse?: string | null;
          reviewed_by?: string | null;
          sells: string;
          status?: string;
          stock_route: string;
          submitted_by?: string | null;
          updated_at?: string;
        };
        Update: {
          channels?: string[];
          check_dangerous_goods?: boolean;
          check_documents?: boolean;
          check_terms_sent?: boolean;
          code?: string;
          company?: string;
          contact_name?: string;
          country?: string | null;
          created_at?: string;
          decided_at?: string | null;
          decline_reason?: string | null;
          email?: string;
          has_batteries?: boolean;
          has_liquids?: boolean;
          id?: string;
          orders_band?: string;
          org_id?: string | null;
          phone?: string | null;
          plan_code?: string | null;
          preferred_warehouse?: string | null;
          reviewed_by?: string | null;
          sells?: string;
          status?: string;
          stock_route?: string;
          submitted_by?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_applications_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_applications_plan_fk";
            columns: ["plan_code"];
            isOneToOne: false;
            referencedRelation: "wh_rate_plans";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "wh_applications_preferred_warehouse_fkey";
            columns: ["preferred_warehouse"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_asn_lines: {
        Row: {
          asn_id: string;
          expected_qty: number;
          id: string;
          item_id: string;
          received_damaged: number | null;
          received_good: number | null;
          status: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          asn_id: string;
          expected_qty: number;
          id?: string;
          item_id: string;
          received_damaged?: number | null;
          received_good?: number | null;
          status?: string;
          updated_at?: string;
        };
        Update: {
          asn_id?: string;
          expected_qty?: number;
          id?: string;
          item_id?: string;
          received_damaged?: number | null;
          received_good?: number | null;
          status?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_asn_lines_asn_id_fkey";
            columns: ["asn_id"];
            isOneToOne: false;
            referencedRelation: "wh_asns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_asn_lines_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_asns: {
        Row: {
          booked_slot_at: string | null;
          cancel_reason: string | null;
          cartons: number | null;
          client_note: string | null;
          code: string;
          created_at: string;
          created_by: string | null;
          expected_date: string;
          id: string;
          org_id: string | null;
          pallets: number | null;
          received_at: string | null;
          source: string;
          status: string;
          updated_at: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          booked_slot_at?: string | null;
          cancel_reason?: string | null;
          cartons?: number | null;
          client_note?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          expected_date: string;
          id?: string;
          org_id?: string | null;
          pallets?: number | null;
          received_at?: string | null;
          source: string;
          status?: string;
          updated_at?: string;
          warehouse_code: string;
        };
        Update: {
          booked_slot_at?: string | null;
          cancel_reason?: string | null;
          cartons?: number | null;
          client_note?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          expected_date?: string;
          id?: string;
          org_id?: string | null;
          pallets?: number | null;
          received_at?: string | null;
          source?: string;
          status?: string;
          updated_at?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_asns_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_asns_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_bin_stock: {
        Row: {
          bin_id: string;
          id: string;
          item_id: string;
          lot_id: string;
          pallet_id: string | null;
          qty: number;
          updated_at: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          bin_id: string;
          id?: string;
          item_id: string;
          lot_id: string;
          pallet_id?: string | null;
          qty: number;
          updated_at?: string;
          warehouse_code: string;
        };
        Update: {
          bin_id?: string;
          id?: string;
          item_id?: string;
          lot_id?: string;
          pallet_id?: string | null;
          qty?: number;
          updated_at?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_bin_stock_bin_id_fkey";
            columns: ["bin_id"];
            isOneToOne: false;
            referencedRelation: "wh_bins";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_bin_stock_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_bin_stock_lot_id_fkey";
            columns: ["lot_id"];
            isOneToOne: false;
            referencedRelation: "wh_lots";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_bin_stock_pallet_id_fkey";
            columns: ["pallet_id"];
            isOneToOne: false;
            referencedRelation: "wh_pallets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_bin_stock_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_bins: {
        Row: {
          block_reason: string | null;
          code: string;
          created_at: string;
          created_by: string | null;
          id: string;
          status: string;
          updated_at: string;
          warehouse_code: string;
          zone: string | null;
        };
        ComputedFields: never;
        Insert: {
          block_reason?: string | null;
          code: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          status?: string;
          updated_at?: string;
          warehouse_code: string;
          zone?: string | null;
        };
        Update: {
          block_reason?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          status?: string;
          updated_at?: string;
          warehouse_code?: string;
          zone?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "wh_bins_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_boxes: {
        Row: {
          active: boolean;
          code: string;
          created_at: string;
          height_mm: number | null;
          id: string;
          length_mm: number | null;
          name: string;
          tare_g: number;
          updated_at: string;
          updated_by: string | null;
          warehouse_code: string;
          width_mm: number | null;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          code: string;
          created_at?: string;
          height_mm?: number | null;
          id?: string;
          length_mm?: number | null;
          name: string;
          tare_g: number;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code: string;
          width_mm?: number | null;
        };
        Update: {
          active?: boolean;
          code?: string;
          created_at?: string;
          height_mm?: number | null;
          id?: string;
          length_mm?: number | null;
          name?: string;
          tare_g?: number;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code?: string;
          width_mm?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "wh_boxes_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_carrier_accounts: {
        Row: {
          active: boolean;
          carrier: string;
          created_at: string;
          credential_env: string | null;
          id: string;
          last_check_at: string | null;
          last_check_message: string | null;
          last_check_ok: boolean | null;
          mode: string;
          name: string;
          updated_at: string;
          updated_by: string | null;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          carrier: string;
          created_at?: string;
          credential_env?: string | null;
          id?: string;
          last_check_at?: string | null;
          last_check_message?: string | null;
          last_check_ok?: boolean | null;
          mode: string;
          name: string;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code: string;
        };
        Update: {
          active?: boolean;
          carrier?: string;
          created_at?: string;
          credential_env?: string | null;
          id?: string;
          last_check_at?: string | null;
          last_check_message?: string | null;
          last_check_ok?: boolean | null;
          mode?: string;
          name?: string;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_carrier_accounts_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_carrier_rule_versions: {
        Row: {
          approved_at: string | null;
          approved_by: string | null;
          created_at: string;
          decided_at: string | null;
          fallback_service_id: string;
          id: string;
          note: string | null;
          proposed_at: string;
          proposed_by: string | null;
          reject_reason: string | null;
          rejected_by: string | null;
          status: string;
          version: number;
          warehouse_code: string;
          wh_carrier_version_json: Json | null;
        };
        ComputedFields: "wh_carrier_version_json";
        Insert: {
          approved_at?: string | null;
          approved_by?: string | null;
          created_at?: string;
          decided_at?: string | null;
          fallback_service_id: string;
          id?: string;
          note?: string | null;
          proposed_at?: string;
          proposed_by?: string | null;
          reject_reason?: string | null;
          rejected_by?: string | null;
          status?: string;
          version: number;
          warehouse_code: string;
        };
        Update: {
          approved_at?: string | null;
          approved_by?: string | null;
          created_at?: string;
          decided_at?: string | null;
          fallback_service_id?: string;
          id?: string;
          note?: string | null;
          proposed_at?: string;
          proposed_by?: string | null;
          reject_reason?: string | null;
          rejected_by?: string | null;
          status?: string;
          version?: number;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_carrier_rule_versions_fallback_service_id_fkey";
            columns: ["fallback_service_id"];
            isOneToOne: false;
            referencedRelation: "wh_carrier_services";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_carrier_rule_versions_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_carrier_rules: {
        Row: {
          countries: string[];
          id: string;
          max_weight_g: number | null;
          min_weight_g: number | null;
          product_type: string;
          seq: number;
          service_id: string;
          version_id: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          countries?: string[];
          id?: string;
          max_weight_g?: number | null;
          min_weight_g?: number | null;
          product_type?: string;
          seq: number;
          service_id: string;
          version_id: string;
          warehouse_code: string;
        };
        Update: {
          countries?: string[];
          id?: string;
          max_weight_g?: number | null;
          min_weight_g?: number | null;
          product_type?: string;
          seq?: number;
          service_id?: string;
          version_id?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_carrier_rules_service_id_fkey";
            columns: ["service_id"];
            isOneToOne: false;
            referencedRelation: "wh_carrier_services";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_carrier_rules_version_id_fkey";
            columns: ["version_id"];
            isOneToOne: false;
            referencedRelation: "wh_carrier_rule_versions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_carrier_rules_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_carrier_services: {
        Row: {
          accepts_battery: boolean;
          accepts_liquid: boolean;
          accepts_magnet: boolean;
          account_id: string;
          active: boolean;
          code: string;
          created_at: string;
          id: string;
          level: string;
          max_weight_g: number | null;
          name: string;
          updated_at: string;
          updated_by: string | null;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          accepts_battery?: boolean;
          accepts_liquid?: boolean;
          accepts_magnet?: boolean;
          account_id: string;
          active?: boolean;
          code: string;
          created_at?: string;
          id?: string;
          level?: string;
          max_weight_g?: number | null;
          name: string;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code: string;
        };
        Update: {
          accepts_battery?: boolean;
          accepts_liquid?: boolean;
          accepts_magnet?: boolean;
          account_id?: string;
          active?: boolean;
          code?: string;
          created_at?: string;
          id?: string;
          level?: string;
          max_weight_g?: number | null;
          name?: string;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_carrier_services_account_id_fkey";
            columns: ["account_id"];
            isOneToOne: false;
            referencedRelation: "wh_carrier_accounts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_carrier_services_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_client_skus: {
        Row: {
          barcode: string | null;
          created_at: string;
          created_by: string | null;
          has_battery: boolean;
          has_liquid: boolean;
          id: string;
          image_path: string | null;
          item_id: string;
          name: string;
          org_id: string;
          sku: string;
          status: string;
          updated_at: string;
          weight_g: number | null;
        };
        ComputedFields: never;
        Insert: {
          barcode?: string | null;
          created_at?: string;
          created_by?: string | null;
          has_battery?: boolean;
          has_liquid?: boolean;
          id?: string;
          image_path?: string | null;
          item_id: string;
          name: string;
          org_id: string;
          sku: string;
          status?: string;
          updated_at?: string;
          weight_g?: number | null;
        };
        Update: {
          barcode?: string | null;
          created_at?: string;
          created_by?: string | null;
          has_battery?: boolean;
          has_liquid?: boolean;
          id?: string;
          image_path?: string | null;
          item_id?: string;
          name?: string;
          org_id?: string;
          sku?: string;
          status?: string;
          updated_at?: string;
          weight_g?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "wh_client_skus_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: true;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_client_skus_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_clients: {
        Row: {
          application_id: string | null;
          approved_by: string | null;
          created_at: string;
          org_id: string;
          plan_code: string;
          preferred_warehouse: string | null;
          status: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          application_id?: string | null;
          approved_by?: string | null;
          created_at?: string;
          org_id: string;
          plan_code: string;
          preferred_warehouse?: string | null;
          status?: string;
          updated_at?: string;
        };
        Update: {
          application_id?: string | null;
          approved_by?: string | null;
          created_at?: string;
          org_id?: string;
          plan_code?: string;
          preferred_warehouse?: string | null;
          status?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_clients_application_id_fkey";
            columns: ["application_id"];
            isOneToOne: false;
            referencedRelation: "wh_applications";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_clients_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: true;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_clients_plan_code_fkey";
            columns: ["plan_code"];
            isOneToOne: false;
            referencedRelation: "wh_rate_plans";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "wh_clients_preferred_warehouse_fkey";
            columns: ["preferred_warehouse"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_counts: {
        Row: {
          counted_by: string | null;
          created_at: string;
          id: string;
          line_id: string;
          note: string | null;
          pass: number;
          photo_paths: string[] | null;
          qty_damaged: number;
          qty_good: number;
        };
        ComputedFields: never;
        Insert: {
          counted_by?: string | null;
          created_at?: string;
          id?: string;
          line_id: string;
          note?: string | null;
          pass: number;
          photo_paths?: string[] | null;
          qty_damaged: number;
          qty_good: number;
        };
        Update: {
          counted_by?: string | null;
          created_at?: string;
          id?: string;
          line_id?: string;
          note?: string | null;
          pass?: number;
          photo_paths?: string[] | null;
          qty_damaged?: number;
          qty_good?: number;
        };
        Relationships: [
          {
            foreignKeyName: "wh_counts_line_id_fkey";
            columns: ["line_id"];
            isOneToOne: false;
            referencedRelation: "wh_asn_lines";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_dispatches: {
        Row: {
          account_id: string;
          cancel_reason: string | null;
          closed_at: string | null;
          closed_by: string | null;
          code: string;
          created_at: string;
          created_by: string | null;
          handed_to: string | null;
          id: string;
          manifest_no: string | null;
          status: string;
          updated_at: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          account_id: string;
          cancel_reason?: string | null;
          closed_at?: string | null;
          closed_by?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          handed_to?: string | null;
          id?: string;
          manifest_no?: string | null;
          status?: string;
          updated_at?: string;
          warehouse_code: string;
        };
        Update: {
          account_id?: string;
          cancel_reason?: string | null;
          closed_at?: string | null;
          closed_by?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          handed_to?: string | null;
          id?: string;
          manifest_no?: string | null;
          status?: string;
          updated_at?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_dispatches_account_id_fkey";
            columns: ["account_id"];
            isOneToOne: false;
            referencedRelation: "wh_carrier_accounts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_dispatches_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_dock_slots: {
        Row: {
          arrived_at: string | null;
          asn_id: string | null;
          booked_by: string | null;
          cancel_reason: string | null;
          created_at: string;
          dock: string;
          done_at: string | null;
          ends_at: string;
          id: string;
          load_note: string | null;
          starts_at: string;
          status: string;
          unloading_at: string | null;
          updated_at: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          arrived_at?: string | null;
          asn_id?: string | null;
          booked_by?: string | null;
          cancel_reason?: string | null;
          created_at?: string;
          dock: string;
          done_at?: string | null;
          ends_at: string;
          id?: string;
          load_note?: string | null;
          starts_at: string;
          status?: string;
          unloading_at?: string | null;
          updated_at?: string;
          warehouse_code: string;
        };
        Update: {
          arrived_at?: string | null;
          asn_id?: string | null;
          booked_by?: string | null;
          cancel_reason?: string | null;
          created_at?: string;
          dock?: string;
          done_at?: string | null;
          ends_at?: string;
          id?: string;
          load_note?: string | null;
          starts_at?: string;
          status?: string;
          unloading_at?: string | null;
          updated_at?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_dock_slots_asn_id_fkey";
            columns: ["asn_id"];
            isOneToOne: false;
            referencedRelation: "wh_asns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_dock_slots_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_exceptions: {
        Row: {
          asn_id: string | null;
          assigned_at: string | null;
          code: string;
          created_at: string;
          id: string;
          kind: string;
          lot_id: string | null;
          order_id: string | null;
          org_id: string | null;
          owner_id: string | null;
          parcel_id: string | null;
          raised_by: string | null;
          resolution: string | null;
          resolution_action: string | null;
          resolved_at: string | null;
          resolved_by: string | null;
          source: string;
          status: string;
          title: string;
          updated_at: string;
          warehouse_code: string;
          wh_exception_actions: string[] | null;
          wh_exception_held: boolean | null;
        };
        ComputedFields: "wh_exception_actions" | "wh_exception_held";
        Insert: {
          asn_id?: string | null;
          assigned_at?: string | null;
          code?: string;
          created_at?: string;
          id?: string;
          kind: string;
          lot_id?: string | null;
          order_id?: string | null;
          org_id?: string | null;
          owner_id?: string | null;
          parcel_id?: string | null;
          raised_by?: string | null;
          resolution?: string | null;
          resolution_action?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          source?: string;
          status?: string;
          title: string;
          updated_at?: string;
          warehouse_code: string;
        };
        Update: {
          asn_id?: string | null;
          assigned_at?: string | null;
          code?: string;
          created_at?: string;
          id?: string;
          kind?: string;
          lot_id?: string | null;
          order_id?: string | null;
          org_id?: string | null;
          owner_id?: string | null;
          parcel_id?: string | null;
          raised_by?: string | null;
          resolution?: string | null;
          resolution_action?: string | null;
          resolved_at?: string | null;
          resolved_by?: string | null;
          source?: string;
          status?: string;
          title?: string;
          updated_at?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_exceptions_asn_id_fkey";
            columns: ["asn_id"];
            isOneToOne: false;
            referencedRelation: "wh_asns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_exceptions_lot_id_fkey";
            columns: ["lot_id"];
            isOneToOne: false;
            referencedRelation: "wh_lots";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_exceptions_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_exceptions_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_exceptions_parcel_id_fkey";
            columns: ["parcel_id"];
            isOneToOne: false;
            referencedRelation: "wh_parcels";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_exceptions_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_freight_pallets: {
        Row: {
          closed_at: string | null;
          closed_by: string | null;
          code: string;
          created_at: string;
          created_by: string | null;
          destination: string;
          dispatched_at: string | null;
          dispatched_by: string | null;
          forwarder: string | null;
          gross_weight_g: number | null;
          height_mm: number | null;
          id: string;
          length_mm: number | null;
          reference: string | null;
          status: string;
          updated_at: string;
          warehouse_code: string;
          width_mm: number | null;
        };
        ComputedFields: never;
        Insert: {
          closed_at?: string | null;
          closed_by?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          destination: string;
          dispatched_at?: string | null;
          dispatched_by?: string | null;
          forwarder?: string | null;
          gross_weight_g?: number | null;
          height_mm?: number | null;
          id?: string;
          length_mm?: number | null;
          reference?: string | null;
          status?: string;
          updated_at?: string;
          warehouse_code: string;
          width_mm?: number | null;
        };
        Update: {
          closed_at?: string | null;
          closed_by?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          destination?: string;
          dispatched_at?: string | null;
          dispatched_by?: string | null;
          forwarder?: string | null;
          gross_weight_g?: number | null;
          height_mm?: number | null;
          id?: string;
          length_mm?: number | null;
          reference?: string | null;
          status?: string;
          updated_at?: string;
          warehouse_code?: string;
          width_mm?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "wh_freight_pallets_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_freight_parcels: {
        Row: {
          added_at: string;
          added_by: string | null;
          order_id: string;
          pallet_id: string;
          parcel_id: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          added_at?: string;
          added_by?: string | null;
          order_id: string;
          pallet_id: string;
          parcel_id: string;
          warehouse_code: string;
        };
        Update: {
          added_at?: string;
          added_by?: string | null;
          order_id?: string;
          pallet_id?: string;
          parcel_id?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_freight_parcels_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_freight_parcels_pallet_id_fkey";
            columns: ["pallet_id"];
            isOneToOne: false;
            referencedRelation: "wh_freight_pallets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_freight_parcels_parcel_id_fkey";
            columns: ["parcel_id"];
            isOneToOne: true;
            referencedRelation: "wh_parcels";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_freight_parcels_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_invoice_lines: {
        Row: {
          amount_cents: number;
          created_at: string;
          description: string;
          document_line_id: string | null;
          id: string;
          invoice_id: string;
          kind: string;
          qty: number;
          rate_version: number | null;
          rate_version_id: string | null;
          refs: NonNullable<Json>;
          seq: number;
          unit_cents: number;
          unit_label: string | null;
          warehouse_code: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_cents: number;
          created_at?: string;
          description: string;
          document_line_id?: string | null;
          id?: string;
          invoice_id: string;
          kind: string;
          qty: number;
          rate_version?: number | null;
          rate_version_id?: string | null;
          refs?: NonNullable<Json>;
          seq: number;
          unit_cents: number;
          unit_label?: string | null;
          warehouse_code?: string | null;
        };
        Update: {
          amount_cents?: number;
          created_at?: string;
          description?: string;
          document_line_id?: string | null;
          id?: string;
          invoice_id?: string;
          kind?: string;
          qty?: number;
          rate_version?: number | null;
          rate_version_id?: string | null;
          refs?: NonNullable<Json>;
          seq?: number;
          unit_cents?: number;
          unit_label?: string | null;
          warehouse_code?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "wh_invoice_lines_document_line_id_fkey";
            columns: ["document_line_id"];
            isOneToOne: false;
            referencedRelation: "invoice_lines";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_invoice_lines_invoice_id_fkey";
            columns: ["invoice_id"];
            isOneToOne: false;
            referencedRelation: "wh_invoices";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_invoices: {
        Row: {
          document_id: string;
          id: string;
          issued_at: string;
          issued_by: string | null;
          minimum_cents: number | null;
          org_id: string;
          period: string;
          plan_code: string;
          subtotal_cents: number;
          topup_cents: number;
          total_cents: number;
        };
        ComputedFields: never;
        Insert: {
          document_id: string;
          id?: string;
          issued_at?: string;
          issued_by?: string | null;
          minimum_cents?: number | null;
          org_id: string;
          period: string;
          plan_code: string;
          subtotal_cents: number;
          topup_cents?: number;
          total_cents: number;
        };
        Update: {
          document_id?: string;
          id?: string;
          issued_at?: string;
          issued_by?: string | null;
          minimum_cents?: number | null;
          org_id?: string;
          period?: string;
          plan_code?: string;
          subtotal_cents?: number;
          topup_cents?: number;
          total_cents?: number;
        };
        Relationships: [
          {
            foreignKeyName: "wh_invoices_document_id_fkey";
            columns: ["document_id"];
            isOneToOne: true;
            referencedRelation: "documents";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_invoices_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_label_prints: {
        Row: {
          copies: number;
          created_at: string;
          id: string;
          kind: string;
          printed_by: string | null;
          ref: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          copies: number;
          created_at?: string;
          id?: string;
          kind: string;
          printed_by?: string | null;
          ref: string;
          warehouse_code: string;
        };
        Update: {
          copies?: number;
          created_at?: string;
          id?: string;
          kind?: string;
          printed_by?: string | null;
          ref?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_label_prints_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_label_scans: {
        Row: {
          actor_id: string | null;
          code: string;
          created_at: string;
          exception_id: string | null;
          id: string;
          order_id: string;
          result: string;
          shipment_id: string | null;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          code: string;
          created_at?: string;
          exception_id?: string | null;
          id?: string;
          order_id: string;
          result: string;
          shipment_id?: string | null;
          warehouse_code: string;
        };
        Update: {
          actor_id?: string | null;
          code?: string;
          created_at?: string;
          exception_id?: string | null;
          id?: string;
          order_id?: string;
          result?: string;
          shipment_id?: string | null;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_label_scans_exception_id_fkey";
            columns: ["exception_id"];
            isOneToOne: false;
            referencedRelation: "wh_exceptions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_label_scans_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_label_scans_shipment_id_fkey";
            columns: ["shipment_id"];
            isOneToOne: false;
            referencedRelation: "wh_shipments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_label_scans_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_location_moves: {
        Row: {
          actor_id: string | null;
          created_at: string;
          from_bin: string | null;
          id: string;
          item_id: string;
          kind: string;
          lot_id: string;
          pallet_id: string | null;
          qty: number;
          reason: string | null;
          to_bin: string | null;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          created_at?: string;
          from_bin?: string | null;
          id?: string;
          item_id: string;
          kind: string;
          lot_id: string;
          pallet_id?: string | null;
          qty: number;
          reason?: string | null;
          to_bin?: string | null;
          warehouse_code: string;
        };
        Update: {
          actor_id?: string | null;
          created_at?: string;
          from_bin?: string | null;
          id?: string;
          item_id?: string;
          kind?: string;
          lot_id?: string;
          pallet_id?: string | null;
          qty?: number;
          reason?: string | null;
          to_bin?: string | null;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_location_moves_from_bin_fkey";
            columns: ["from_bin"];
            isOneToOne: false;
            referencedRelation: "wh_bins";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_location_moves_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_location_moves_lot_id_fkey";
            columns: ["lot_id"];
            isOneToOne: false;
            referencedRelation: "wh_lots";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_location_moves_pallet_id_fkey";
            columns: ["pallet_id"];
            isOneToOne: false;
            referencedRelation: "wh_pallets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_location_moves_to_bin_fkey";
            columns: ["to_bin"];
            isOneToOne: false;
            referencedRelation: "wh_bins";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_location_moves_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_lots: {
        Row: {
          approve_reason: string | null;
          approved_at: string | null;
          approved_by: string | null;
          asn_line_id: string | null;
          created_at: string;
          created_by: string | null;
          id: string;
          item_id: string;
          lot_code: string;
          org_id: string | null;
          qty: number;
          status: string;
          updated_at: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          approve_reason?: string | null;
          approved_at?: string | null;
          approved_by?: string | null;
          asn_line_id?: string | null;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          item_id: string;
          lot_code?: string;
          org_id?: string | null;
          qty: number;
          status: string;
          updated_at?: string;
          warehouse_code: string;
        };
        Update: {
          approve_reason?: string | null;
          approved_at?: string | null;
          approved_by?: string | null;
          asn_line_id?: string | null;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          item_id?: string;
          lot_code?: string;
          org_id?: string | null;
          qty?: number;
          status?: string;
          updated_at?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_lots_asn_line_id_fkey";
            columns: ["asn_line_id"];
            isOneToOne: false;
            referencedRelation: "wh_asn_lines";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_lots_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_lots_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_lots_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_material_moves: {
        Row: {
          actor_id: string | null;
          balance_after: number;
          created_at: string;
          delta: number;
          id: string;
          kind: string;
          material_id: string;
          order_id: string | null;
          parcel_id: string | null;
          qty: number;
          reason: string | null;
          usage_id: string | null;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          balance_after: number;
          created_at?: string;
          delta: number;
          id?: string;
          kind: string;
          material_id: string;
          order_id?: string | null;
          parcel_id?: string | null;
          qty: number;
          reason?: string | null;
          usage_id?: string | null;
          warehouse_code: string;
        };
        Update: {
          actor_id?: string | null;
          balance_after?: number;
          created_at?: string;
          delta?: number;
          id?: string;
          kind?: string;
          material_id?: string;
          order_id?: string | null;
          parcel_id?: string | null;
          qty?: number;
          reason?: string | null;
          usage_id?: string | null;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_material_moves_material_id_fkey";
            columns: ["material_id"];
            isOneToOne: false;
            referencedRelation: "wh_materials";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_material_moves_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_material_usage: {
        Row: {
          charge_cents: number | null;
          created_at: string;
          created_by: string | null;
          id: string;
          invoiced_at: string | null;
          material_id: string;
          move_id: string;
          order_id: string;
          org_id: string | null;
          parcel_id: string | null;
          qty: number;
          source: string;
          unit_charge_cents: number | null;
          void_move_id: string | null;
          void_reason: string | null;
          voided_at: string | null;
          voided_by: string | null;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          charge_cents?: number | null;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          invoiced_at?: string | null;
          material_id: string;
          move_id: string;
          order_id: string;
          org_id?: string | null;
          parcel_id?: string | null;
          qty: number;
          source: string;
          unit_charge_cents?: number | null;
          void_move_id?: string | null;
          void_reason?: string | null;
          voided_at?: string | null;
          voided_by?: string | null;
          warehouse_code: string;
        };
        Update: {
          charge_cents?: number | null;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          invoiced_at?: string | null;
          material_id?: string;
          move_id?: string;
          order_id?: string;
          org_id?: string | null;
          parcel_id?: string | null;
          qty?: number;
          source?: string;
          unit_charge_cents?: number | null;
          void_move_id?: string | null;
          void_reason?: string | null;
          voided_at?: string | null;
          voided_by?: string | null;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_material_usage_material_id_fkey";
            columns: ["material_id"];
            isOneToOne: false;
            referencedRelation: "wh_materials";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_material_usage_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_material_usage_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_material_usage_parcel_id_fkey";
            columns: ["parcel_id"];
            isOneToOne: false;
            referencedRelation: "wh_parcels";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_material_usage_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_materials: {
        Row: {
          active: boolean;
          auto_dg_mark: boolean;
          box_id: string | null;
          charge_per_unit_cents: number | null;
          charge_set_at: string | null;
          charge_set_by: string | null;
          code: string;
          created_at: string;
          id: string;
          kind: string;
          low_stock_at: number | null;
          name: string;
          on_hand: number;
          unit: string;
          updated_at: string;
          updated_by: string | null;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          auto_dg_mark?: boolean;
          box_id?: string | null;
          charge_per_unit_cents?: number | null;
          charge_set_at?: string | null;
          charge_set_by?: string | null;
          code: string;
          created_at?: string;
          id?: string;
          kind: string;
          low_stock_at?: number | null;
          name: string;
          on_hand?: number;
          unit?: string;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code: string;
        };
        Update: {
          active?: boolean;
          auto_dg_mark?: boolean;
          box_id?: string | null;
          charge_per_unit_cents?: number | null;
          charge_set_at?: string | null;
          charge_set_by?: string | null;
          code?: string;
          created_at?: string;
          id?: string;
          kind?: string;
          low_stock_at?: number | null;
          name?: string;
          on_hand?: number;
          unit?: string;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_materials_box_id_fkey";
            columns: ["box_id"];
            isOneToOne: true;
            referencedRelation: "wh_boxes";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_materials_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_order_lines: {
        Row: {
          barcode: string | null;
          created_at: string;
          id: string;
          item_id: string;
          name: string;
          order_id: string;
          packed_qty: number;
          picked_qty: number;
          qty: number;
          short_qty: number;
          sku: string;
          unit_weight_g: number | null;
        };
        ComputedFields: never;
        Insert: {
          barcode?: string | null;
          created_at?: string;
          id?: string;
          item_id: string;
          name: string;
          order_id: string;
          packed_qty?: number;
          picked_qty?: number;
          qty: number;
          short_qty?: number;
          sku: string;
          unit_weight_g?: number | null;
        };
        Update: {
          barcode?: string | null;
          created_at?: string;
          id?: string;
          item_id?: string;
          name?: string;
          order_id?: string;
          packed_qty?: number;
          picked_qty?: number;
          qty?: number;
          short_qty?: number;
          sku?: string;
          unit_weight_g?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "wh_order_lines_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_order_lines_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_orders: {
        Row: {
          allocated_at: string | null;
          battery_mark: boolean;
          box_id: string | null;
          cancel_reason: string | null;
          cancelled_at: string | null;
          code: string;
          created_at: string;
          created_by: string | null;
          dg_kinds: string[];
          exception_reason: string | null;
          expected_weight_g: number | null;
          external_ref: string | null;
          has_dangerous_goods: boolean;
          id: string;
          measured_weight_g: number | null;
          org_id: string | null;
          override_at: string | null;
          override_attempts: number;
          override_by: string | null;
          override_locked_at: string | null;
          override_reason: string | null;
          override_weight_g: number | null;
          packed_at: string | null;
          packed_by: string | null;
          picked_at: string | null;
          ship_address: NonNullable<Json>;
          ship_country: string;
          ship_name: string;
          ship_phone: string | null;
          shipped_at: string | null;
          source: string;
          status: string;
          store_order_id: string | null;
          tolerance_g: number | null;
          tracking_token: string | null;
          updated_at: string;
          warehouse_code: string;
          weighed_bench_id: string | null;
          weighed_by: string | null;
          wh_order_row: Json | null;
        };
        ComputedFields: "wh_order_row";
        Insert: {
          allocated_at?: string | null;
          battery_mark?: boolean;
          box_id?: string | null;
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          dg_kinds?: string[];
          exception_reason?: string | null;
          expected_weight_g?: number | null;
          external_ref?: string | null;
          has_dangerous_goods?: boolean;
          id?: string;
          measured_weight_g?: number | null;
          org_id?: string | null;
          override_at?: string | null;
          override_attempts?: number;
          override_by?: string | null;
          override_locked_at?: string | null;
          override_reason?: string | null;
          override_weight_g?: number | null;
          packed_at?: string | null;
          packed_by?: string | null;
          picked_at?: string | null;
          ship_address: NonNullable<Json>;
          ship_country: string;
          ship_name: string;
          ship_phone?: string | null;
          shipped_at?: string | null;
          source: string;
          status?: string;
          store_order_id?: string | null;
          tolerance_g?: number | null;
          tracking_token?: string | null;
          updated_at?: string;
          warehouse_code: string;
          weighed_bench_id?: string | null;
          weighed_by?: string | null;
        };
        Update: {
          allocated_at?: string | null;
          battery_mark?: boolean;
          box_id?: string | null;
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          dg_kinds?: string[];
          exception_reason?: string | null;
          expected_weight_g?: number | null;
          external_ref?: string | null;
          has_dangerous_goods?: boolean;
          id?: string;
          measured_weight_g?: number | null;
          org_id?: string | null;
          override_at?: string | null;
          override_attempts?: number;
          override_by?: string | null;
          override_locked_at?: string | null;
          override_reason?: string | null;
          override_weight_g?: number | null;
          packed_at?: string | null;
          packed_by?: string | null;
          picked_at?: string | null;
          ship_address?: NonNullable<Json>;
          ship_country?: string;
          ship_name?: string;
          ship_phone?: string | null;
          shipped_at?: string | null;
          source?: string;
          status?: string;
          store_order_id?: string | null;
          tolerance_g?: number | null;
          tracking_token?: string | null;
          updated_at?: string;
          warehouse_code?: string;
          weighed_bench_id?: string | null;
          weighed_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "wh_orders_box_id_fkey";
            columns: ["box_id"];
            isOneToOne: false;
            referencedRelation: "wh_boxes";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_orders_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_orders_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_orders_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "wh_orders_weighed_bench_id_fkey";
            columns: ["weighed_bench_id"];
            isOneToOne: false;
            referencedRelation: "wh_scale_benches";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_override_attempts: {
        Row: {
          actor_id: string | null;
          created_at: string;
          expected_weight_g: number | null;
          id: string;
          measured_weight_g: number | null;
          ok: boolean;
          order_id: string;
          parcel_id: string | null;
          reason: string | null;
          supervisor_id: string | null;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          created_at?: string;
          expected_weight_g?: number | null;
          id?: string;
          measured_weight_g?: number | null;
          ok: boolean;
          order_id: string;
          parcel_id?: string | null;
          reason?: string | null;
          supervisor_id?: string | null;
          warehouse_code: string;
        };
        Update: {
          actor_id?: string | null;
          created_at?: string;
          expected_weight_g?: number | null;
          id?: string;
          measured_weight_g?: number | null;
          ok?: boolean;
          order_id?: string;
          parcel_id?: string | null;
          reason?: string | null;
          supervisor_id?: string | null;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_override_attempts_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_override_attempts_parcel_id_fkey";
            columns: ["parcel_id"];
            isOneToOne: false;
            referencedRelation: "wh_parcels";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_override_attempts_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_pack_evidence: {
        Row: {
          created_at: string;
          id: string;
          kind: string;
          order_id: string;
          parcel_id: string | null;
          purged_at: string | null;
          retention_until: string;
          storage_path: string;
          uploaded_by: string | null;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          kind: string;
          order_id: string;
          parcel_id?: string | null;
          purged_at?: string | null;
          retention_until: string;
          storage_path: string;
          uploaded_by?: string | null;
          warehouse_code: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          kind?: string;
          order_id?: string;
          parcel_id?: string | null;
          purged_at?: string | null;
          retention_until?: string;
          storage_path?: string;
          uploaded_by?: string | null;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_pack_evidence_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_pack_evidence_parcel_id_fkey";
            columns: ["parcel_id"];
            isOneToOne: false;
            referencedRelation: "wh_parcels";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_pack_evidence_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_pallet_stays: {
        Row: {
          ended_at: string | null;
          id: string;
          org_id: string | null;
          pallet_id: string;
          started_at: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          ended_at?: string | null;
          id?: string;
          org_id?: string | null;
          pallet_id: string;
          started_at: string;
          warehouse_code: string;
        };
        Update: {
          ended_at?: string | null;
          id?: string;
          org_id?: string | null;
          pallet_id?: string;
          started_at?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_pallet_stays_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_pallet_stays_pallet_id_fkey";
            columns: ["pallet_id"];
            isOneToOne: false;
            referencedRelation: "wh_pallets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_pallet_stays_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_pallets: {
        Row: {
          asn_id: string | null;
          bin_id: string | null;
          code: string;
          created_at: string;
          created_by: string | null;
          id: string;
          note: string | null;
          org_id: string | null;
          status: string;
          updated_at: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          asn_id?: string | null;
          bin_id?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          note?: string | null;
          org_id?: string | null;
          status?: string;
          updated_at?: string;
          warehouse_code: string;
        };
        Update: {
          asn_id?: string | null;
          bin_id?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          note?: string | null;
          org_id?: string | null;
          status?: string;
          updated_at?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_pallets_asn_id_fkey";
            columns: ["asn_id"];
            isOneToOne: false;
            referencedRelation: "wh_asns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_pallets_bin_id_fkey";
            columns: ["bin_id"];
            isOneToOne: false;
            referencedRelation: "wh_bins";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_pallets_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_pallets_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_parcel_items: {
        Row: {
          id: string;
          line_id: string;
          order_id: string;
          parcel_id: string;
          qty: number;
        };
        ComputedFields: never;
        Insert: {
          id?: string;
          line_id: string;
          order_id: string;
          parcel_id: string;
          qty: number;
        };
        Update: {
          id?: string;
          line_id?: string;
          order_id?: string;
          parcel_id?: string;
          qty?: number;
        };
        Relationships: [
          {
            foreignKeyName: "wh_parcel_items_line_id_fkey";
            columns: ["line_id"];
            isOneToOne: false;
            referencedRelation: "wh_order_lines";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_parcel_items_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_parcel_items_parcel_id_fkey";
            columns: ["parcel_id"];
            isOneToOne: false;
            referencedRelation: "wh_parcels";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_parcels: {
        Row: {
          battery_mark: boolean;
          bench_id: string | null;
          box_id: string | null;
          closed_at: string | null;
          closed_by: string | null;
          created_at: string;
          created_by: string | null;
          expected_weight_g: number | null;
          id: string;
          measured_weight_g: number | null;
          order_id: string;
          override_at: string | null;
          override_attempts: number;
          override_by: string | null;
          override_locked_at: string | null;
          override_reason: string | null;
          override_weight_g: number | null;
          seq: number;
          source: string;
          status: string;
          tolerance_g: number | null;
          updated_at: string;
          warehouse_code: string;
          weighed_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          battery_mark?: boolean;
          bench_id?: string | null;
          box_id?: string | null;
          closed_at?: string | null;
          closed_by?: string | null;
          created_at?: string;
          created_by?: string | null;
          expected_weight_g?: number | null;
          id?: string;
          measured_weight_g?: number | null;
          order_id: string;
          override_at?: string | null;
          override_attempts?: number;
          override_by?: string | null;
          override_locked_at?: string | null;
          override_reason?: string | null;
          override_weight_g?: number | null;
          seq: number;
          source?: string;
          status?: string;
          tolerance_g?: number | null;
          updated_at?: string;
          warehouse_code: string;
          weighed_by?: string | null;
        };
        Update: {
          battery_mark?: boolean;
          bench_id?: string | null;
          box_id?: string | null;
          closed_at?: string | null;
          closed_by?: string | null;
          created_at?: string;
          created_by?: string | null;
          expected_weight_g?: number | null;
          id?: string;
          measured_weight_g?: number | null;
          order_id?: string;
          override_at?: string | null;
          override_attempts?: number;
          override_by?: string | null;
          override_locked_at?: string | null;
          override_reason?: string | null;
          override_weight_g?: number | null;
          seq?: number;
          source?: string;
          status?: string;
          tolerance_g?: number | null;
          updated_at?: string;
          warehouse_code?: string;
          weighed_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "wh_parcels_bench_id_fkey";
            columns: ["bench_id"];
            isOneToOne: false;
            referencedRelation: "wh_scale_benches";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_parcels_box_id_fkey";
            columns: ["box_id"];
            isOneToOne: false;
            referencedRelation: "wh_boxes";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_parcels_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_parcels_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_pick_records: {
        Row: {
          bin_id: string;
          created_at: string;
          id: string;
          item_id: string;
          line_id: string;
          lot_id: string;
          movement_id: string | null;
          order_id: string;
          pallet_id: string | null;
          picked_by: string | null;
          qty: number;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          bin_id: string;
          created_at?: string;
          id?: string;
          item_id: string;
          line_id: string;
          lot_id: string;
          movement_id?: string | null;
          order_id: string;
          pallet_id?: string | null;
          picked_by?: string | null;
          qty: number;
          warehouse_code: string;
        };
        Update: {
          bin_id?: string;
          created_at?: string;
          id?: string;
          item_id?: string;
          line_id?: string;
          lot_id?: string;
          movement_id?: string | null;
          order_id?: string;
          pallet_id?: string | null;
          picked_by?: string | null;
          qty?: number;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_pick_records_bin_id_fkey";
            columns: ["bin_id"];
            isOneToOne: false;
            referencedRelation: "wh_bins";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_pick_records_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_pick_records_line_id_fkey";
            columns: ["line_id"];
            isOneToOne: false;
            referencedRelation: "wh_order_lines";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_pick_records_lot_id_fkey";
            columns: ["lot_id"];
            isOneToOne: false;
            referencedRelation: "wh_lots";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_pick_records_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_pick_records_pallet_id_fkey";
            columns: ["pallet_id"];
            isOneToOne: false;
            referencedRelation: "wh_pallets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_pick_records_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_rate_plans: {
        Row: {
          code: string;
          description: string | null;
          name: string;
          sort: number;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          description?: string | null;
          name: string;
          sort?: number;
        };
        Update: {
          code?: string;
          description?: string | null;
          name?: string;
          sort?: number;
        };
        Relationships: [];
      };
      wh_rate_versions: {
        Row: {
          approved_by: string | null;
          created_at: string;
          effective_from: string | null;
          id: string;
          min_monthly_cents: number | null;
          note: string | null;
          pick_pack_extra_cents: number | null;
          pick_pack_first_cents: number | null;
          plan_code: string;
          proposed_by: string;
          receiving_per_carton_cents: number | null;
          reject_reason: string | null;
          returns_per_item_cents: number | null;
          status: string;
          storage_per_cbm_month_cents: number | null;
          storage_per_pallet_month_cents: number | null;
          version: number;
          warehouse_code: string | null;
        };
        ComputedFields: never;
        Insert: {
          approved_by?: string | null;
          created_at?: string;
          effective_from?: string | null;
          id?: string;
          min_monthly_cents?: number | null;
          note?: string | null;
          pick_pack_extra_cents?: number | null;
          pick_pack_first_cents?: number | null;
          plan_code: string;
          proposed_by: string;
          receiving_per_carton_cents?: number | null;
          reject_reason?: string | null;
          returns_per_item_cents?: number | null;
          status?: string;
          storage_per_cbm_month_cents?: number | null;
          storage_per_pallet_month_cents?: number | null;
          version: number;
          warehouse_code?: string | null;
        };
        Update: {
          approved_by?: string | null;
          created_at?: string;
          effective_from?: string | null;
          id?: string;
          min_monthly_cents?: number | null;
          note?: string | null;
          pick_pack_extra_cents?: number | null;
          pick_pack_first_cents?: number | null;
          plan_code?: string;
          proposed_by?: string;
          receiving_per_carton_cents?: number | null;
          reject_reason?: string | null;
          returns_per_item_cents?: number | null;
          status?: string;
          storage_per_cbm_month_cents?: number | null;
          storage_per_pallet_month_cents?: number | null;
          version?: number;
          warehouse_code?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "wh_rate_versions_plan_code_fkey";
            columns: ["plan_code"];
            isOneToOne: false;
            referencedRelation: "wh_rate_plans";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "wh_rate_versions_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_return_lines: {
        Row: {
          condition: string;
          created_at: string;
          id: string;
          item_id: string;
          lot_id: string | null;
          movement_id: string | null;
          name: string;
          qty: number;
          return_id: string;
          sku: string;
        };
        ComputedFields: never;
        Insert: {
          condition?: string;
          created_at?: string;
          id?: string;
          item_id: string;
          lot_id?: string | null;
          movement_id?: string | null;
          name: string;
          qty: number;
          return_id: string;
          sku: string;
        };
        Update: {
          condition?: string;
          created_at?: string;
          id?: string;
          item_id?: string;
          lot_id?: string | null;
          movement_id?: string | null;
          name?: string;
          qty?: number;
          return_id?: string;
          sku?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_return_lines_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_return_lines_lot_id_fkey";
            columns: ["lot_id"];
            isOneToOne: false;
            referencedRelation: "wh_lots";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_return_lines_return_id_fkey";
            columns: ["return_id"];
            isOneToOne: false;
            referencedRelation: "wh_returns";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_return_photos: {
        Row: {
          created_at: string;
          id: string;
          purged_at: string | null;
          return_id: string;
          storage_path: string;
          uploaded_by: string | null;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          purged_at?: string | null;
          return_id: string;
          storage_path: string;
          uploaded_by?: string | null;
          warehouse_code: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          purged_at?: string | null;
          return_id?: string;
          storage_path?: string;
          uploaded_by?: string | null;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_return_photos_return_id_fkey";
            columns: ["return_id"];
            isOneToOne: false;
            referencedRelation: "wh_returns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_return_photos_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_returns: {
        Row: {
          carrier_ref: string | null;
          charge_cents: number | null;
          charge_per_item_cents: number | null;
          charge_units: number | null;
          code: string;
          condition_note: string | null;
          created_at: string;
          decide_by: string | null;
          decided_at: string | null;
          decided_by: string | null;
          decision: string | null;
          decision_source: string | null;
          done_at: string | null;
          done_by: string | null;
          done_note: string | null;
          id: string;
          inspected_at: string | null;
          inspected_by: string | null;
          invoiced_at: string | null;
          order_id: string | null;
          org_id: string;
          outbound_order_id: string | null;
          reason: string | null;
          received_by: string | null;
          send_back_to: Json | null;
          status: string;
          updated_at: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          carrier_ref?: string | null;
          charge_cents?: number | null;
          charge_per_item_cents?: number | null;
          charge_units?: number | null;
          code?: string;
          condition_note?: string | null;
          created_at?: string;
          decide_by?: string | null;
          decided_at?: string | null;
          decided_by?: string | null;
          decision?: string | null;
          decision_source?: string | null;
          done_at?: string | null;
          done_by?: string | null;
          done_note?: string | null;
          id?: string;
          inspected_at?: string | null;
          inspected_by?: string | null;
          invoiced_at?: string | null;
          order_id?: string | null;
          org_id: string;
          outbound_order_id?: string | null;
          reason?: string | null;
          received_by?: string | null;
          send_back_to?: Json | null;
          status?: string;
          updated_at?: string;
          warehouse_code: string;
        };
        Update: {
          carrier_ref?: string | null;
          charge_cents?: number | null;
          charge_per_item_cents?: number | null;
          charge_units?: number | null;
          code?: string;
          condition_note?: string | null;
          created_at?: string;
          decide_by?: string | null;
          decided_at?: string | null;
          decided_by?: string | null;
          decision?: string | null;
          decision_source?: string | null;
          done_at?: string | null;
          done_by?: string | null;
          done_note?: string | null;
          id?: string;
          inspected_at?: string | null;
          inspected_by?: string | null;
          invoiced_at?: string | null;
          order_id?: string | null;
          org_id?: string;
          outbound_order_id?: string | null;
          reason?: string | null;
          received_by?: string | null;
          send_back_to?: Json | null;
          status?: string;
          updated_at?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_returns_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_returns_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_returns_outbound_order_id_fkey";
            columns: ["outbound_order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_returns_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_role_capabilities: {
        Row: {
          action: string;
          label: string;
          role: string;
          sort: number;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          label: string;
          role: string;
          sort?: number;
        };
        Update: {
          action?: string;
          label?: string;
          role?: string;
          sort?: number;
        };
        Relationships: [];
      };
      wh_scale_benches: {
        Row: {
          active: boolean;
          check_every_hours: number | null;
          check_tolerance_g: number;
          code: string;
          created_at: string;
          id: string;
          last_check_at: string | null;
          last_check_ok: boolean | null;
          last_pass_at: string | null;
          locked_at: string | null;
          locked_reason: string | null;
          max_g: number | null;
          name: string;
          status: string;
          updated_at: string;
          updated_by: string | null;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          check_every_hours?: number | null;
          check_tolerance_g: number;
          code: string;
          created_at?: string;
          id?: string;
          last_check_at?: string | null;
          last_check_ok?: boolean | null;
          last_pass_at?: string | null;
          locked_at?: string | null;
          locked_reason?: string | null;
          max_g?: number | null;
          name: string;
          status?: string;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code: string;
        };
        Update: {
          active?: boolean;
          check_every_hours?: number | null;
          check_tolerance_g?: number;
          code?: string;
          created_at?: string;
          id?: string;
          last_check_at?: string | null;
          last_check_ok?: boolean | null;
          last_pass_at?: string | null;
          locked_at?: string | null;
          locked_reason?: string | null;
          max_g?: number | null;
          name?: string;
          status?: string;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_scale_benches_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_scale_checks: {
        Row: {
          bench_id: string;
          checked_by: string | null;
          created_at: string;
          id: string;
          note: string | null;
          passed: boolean;
          reading_g: number;
          reference_g: number;
          tolerance_g: number;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          bench_id: string;
          checked_by?: string | null;
          created_at?: string;
          id?: string;
          note?: string | null;
          passed: boolean;
          reading_g: number;
          reference_g: number;
          tolerance_g: number;
          warehouse_code: string;
        };
        Update: {
          bench_id?: string;
          checked_by?: string | null;
          created_at?: string;
          id?: string;
          note?: string | null;
          passed?: boolean;
          reading_g?: number;
          reference_g?: number;
          tolerance_g?: number;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_scale_checks_bench_id_fkey";
            columns: ["bench_id"];
            isOneToOne: false;
            referencedRelation: "wh_scale_benches";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_scale_checks_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_scan_log: {
        Row: {
          actor_id: string | null;
          code: string;
          created_at: string;
          id: string;
          line_id: string | null;
          order_id: string;
          parcel_id: string | null;
          qty: number;
          result: string;
          station: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          actor_id?: string | null;
          code: string;
          created_at?: string;
          id?: string;
          line_id?: string | null;
          order_id: string;
          parcel_id?: string | null;
          qty?: number;
          result: string;
          station: string;
          warehouse_code: string;
        };
        Update: {
          actor_id?: string | null;
          code?: string;
          created_at?: string;
          id?: string;
          line_id?: string | null;
          order_id?: string;
          parcel_id?: string | null;
          qty?: number;
          result?: string;
          station?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_scan_log_line_id_fkey";
            columns: ["line_id"];
            isOneToOne: false;
            referencedRelation: "wh_order_lines";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_scan_log_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_scan_log_parcel_id_fkey";
            columns: ["parcel_id"];
            isOneToOne: false;
            referencedRelation: "wh_parcels";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_scan_log_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_serials: {
        Row: {
          created_at: string;
          created_by: string | null;
          id: string;
          item_id: string;
          lot_id: string;
          serial: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          item_id: string;
          lot_id: string;
          serial: string;
          warehouse_code: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          item_id?: string;
          lot_id?: string;
          serial?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_serials_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_serials_lot_id_fkey";
            columns: ["lot_id"];
            isOneToOne: false;
            referencedRelation: "wh_lots";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_serials_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_service_settings: {
        Row: {
          dock_to_shelf_target_hours: number | null;
          handoff_target_hours: number | null;
          return_photo_retention_days: number | null;
          updated_at: string;
          updated_by: string | null;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          dock_to_shelf_target_hours?: number | null;
          handoff_target_hours?: number | null;
          return_photo_retention_days?: number | null;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code: string;
        };
        Update: {
          dock_to_shelf_target_hours?: number | null;
          handoff_target_hours?: number | null;
          return_photo_retention_days?: number | null;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_service_settings_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: true;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_settings: {
        Row: {
          evidence_retention_days: number;
          updated_at: string;
          updated_by: string | null;
          warehouse_code: string;
          weight_tolerance_g: number;
          weight_tolerance_pct: number;
        };
        ComputedFields: never;
        Insert: {
          evidence_retention_days?: number;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code: string;
          weight_tolerance_g?: number;
          weight_tolerance_pct?: number;
        };
        Update: {
          evidence_retention_days?: number;
          updated_at?: string;
          updated_by?: string | null;
          warehouse_code?: string;
          weight_tolerance_g?: number;
          weight_tolerance_pct?: number;
        };
        Relationships: [
          {
            foreignKeyName: "wh_settings_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: true;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_shipment_customs: {
        Row: {
          block_below_pct: number | null;
          created_at: string;
          declared_usd_cents: number | null;
          duty_type: string | null;
          policy_id: string | null;
          scope: string;
          shipment_id: string;
          snapshot: NonNullable<Json>;
          store_order_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          block_below_pct?: number | null;
          created_at?: string;
          declared_usd_cents?: number | null;
          duty_type?: string | null;
          policy_id?: string | null;
          scope: string;
          shipment_id: string;
          snapshot: NonNullable<Json>;
          store_order_id?: string | null;
        };
        Update: {
          block_below_pct?: number | null;
          created_at?: string;
          declared_usd_cents?: number | null;
          duty_type?: string | null;
          policy_id?: string | null;
          scope?: string;
          shipment_id?: string;
          snapshot?: NonNullable<Json>;
          store_order_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "wh_shipment_customs_policy_id_fkey";
            columns: ["policy_id"];
            isOneToOne: false;
            referencedRelation: "customs_policy";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_shipment_customs_shipment_id_fkey";
            columns: ["shipment_id"];
            isOneToOne: true;
            referencedRelation: "wh_shipments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_shipment_customs_store_order_id_fkey";
            columns: ["store_order_id"];
            isOneToOne: false;
            referencedRelation: "store_orders";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_shipments: {
        Row: {
          account_id: string;
          carrier: string;
          code: string;
          confirmed_at: string | null;
          confirmed_by: string | null;
          created_at: string;
          created_by: string | null;
          delivered_at: string | null;
          dispatch_id: string | null;
          handed_over_at: string | null;
          handed_over_by: string | null;
          id: string;
          label_path: string;
          last_event_at: string | null;
          legacy_shipment_id: string | null;
          order_id: string;
          parcel_id: string;
          rule_reason: string | null;
          rule_version_id: string | null;
          sandbox: boolean;
          service_code: string;
          service_id: string;
          service_name: string;
          status: string;
          tracking_no: string;
          updated_at: string;
          void_reason: string | null;
          voided_at: string | null;
          voided_by: string | null;
          warehouse_code: string;
          weight_g: number | null;
          wh_label_json: Json | null;
        };
        ComputedFields: "wh_label_json";
        Insert: {
          account_id: string;
          carrier: string;
          code?: string;
          confirmed_at?: string | null;
          confirmed_by?: string | null;
          created_at?: string;
          created_by?: string | null;
          delivered_at?: string | null;
          dispatch_id?: string | null;
          handed_over_at?: string | null;
          handed_over_by?: string | null;
          id?: string;
          label_path: string;
          last_event_at?: string | null;
          legacy_shipment_id?: string | null;
          order_id: string;
          parcel_id: string;
          rule_reason?: string | null;
          rule_version_id?: string | null;
          sandbox: boolean;
          service_code: string;
          service_id: string;
          service_name: string;
          status?: string;
          tracking_no: string;
          updated_at?: string;
          void_reason?: string | null;
          voided_at?: string | null;
          voided_by?: string | null;
          warehouse_code: string;
          weight_g?: number | null;
        };
        Update: {
          account_id?: string;
          carrier?: string;
          code?: string;
          confirmed_at?: string | null;
          confirmed_by?: string | null;
          created_at?: string;
          created_by?: string | null;
          delivered_at?: string | null;
          dispatch_id?: string | null;
          handed_over_at?: string | null;
          handed_over_by?: string | null;
          id?: string;
          label_path?: string;
          last_event_at?: string | null;
          legacy_shipment_id?: string | null;
          order_id?: string;
          parcel_id?: string;
          rule_reason?: string | null;
          rule_version_id?: string | null;
          sandbox?: boolean;
          service_code?: string;
          service_id?: string;
          service_name?: string;
          status?: string;
          tracking_no?: string;
          updated_at?: string;
          void_reason?: string | null;
          voided_at?: string | null;
          voided_by?: string | null;
          warehouse_code?: string;
          weight_g?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "wh_shipments_account_id_fkey";
            columns: ["account_id"];
            isOneToOne: false;
            referencedRelation: "wh_carrier_accounts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_shipments_dispatch_id_fkey";
            columns: ["dispatch_id"];
            isOneToOne: false;
            referencedRelation: "wh_dispatches";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_shipments_legacy_shipment_id_fkey";
            columns: ["legacy_shipment_id"];
            isOneToOne: false;
            referencedRelation: "shipments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_shipments_legacy_shipment_id_fkey";
            columns: ["legacy_shipment_id"];
            isOneToOne: false;
            referencedRelation: "warehouse_shipments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_shipments_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_shipments_parcel_id_fkey";
            columns: ["parcel_id"];
            isOneToOne: false;
            referencedRelation: "wh_parcels";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_shipments_rule_version_id_fkey";
            columns: ["rule_version_id"];
            isOneToOne: false;
            referencedRelation: "wh_carrier_rule_versions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_shipments_service_id_fkey";
            columns: ["service_id"];
            isOneToOne: false;
            referencedRelation: "wh_carrier_services";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_shipments_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_supervisor_pins: {
        Row: {
          failed_count: number;
          locked_at: string | null;
          pin_hash: string;
          set_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          failed_count?: number;
          locked_at?: string | null;
          pin_hash: string;
          set_at?: string;
          user_id: string;
        };
        Update: {
          failed_count?: number;
          locked_at?: string | null;
          pin_hash?: string;
          set_at?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      wh_support_links: {
        Row: {
          asn_id: string | null;
          created_at: string;
          kind: string;
          order_id: string | null;
          org_id: string;
          return_id: string | null;
          ticket_id: string;
        };
        ComputedFields: never;
        Insert: {
          asn_id?: string | null;
          created_at?: string;
          kind: string;
          order_id?: string | null;
          org_id: string;
          return_id?: string | null;
          ticket_id: string;
        };
        Update: {
          asn_id?: string | null;
          created_at?: string;
          kind?: string;
          order_id?: string | null;
          org_id?: string;
          return_id?: string | null;
          ticket_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_support_links_asn_id_fkey";
            columns: ["asn_id"];
            isOneToOne: false;
            referencedRelation: "wh_asns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_support_links_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "wh_orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_support_links_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_support_links_return_id_fkey";
            columns: ["return_id"];
            isOneToOne: false;
            referencedRelation: "wh_returns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_support_links_ticket_id_fkey";
            columns: ["ticket_id"];
            isOneToOne: true;
            referencedRelation: "tickets";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_tracking_events: {
        Row: {
          created_at: string;
          created_by: string | null;
          description: string;
          id: string;
          location: string | null;
          occurred_at: string;
          pallet_id: string | null;
          provider_event_id: string | null;
          shipment_id: string | null;
          source: string;
          status: string;
          warehouse_code: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          description: string;
          id?: string;
          location?: string | null;
          occurred_at: string;
          pallet_id?: string | null;
          provider_event_id?: string | null;
          shipment_id?: string | null;
          source: string;
          status: string;
          warehouse_code: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          description?: string;
          id?: string;
          location?: string | null;
          occurred_at?: string;
          pallet_id?: string | null;
          provider_event_id?: string | null;
          shipment_id?: string | null;
          source?: string;
          status?: string;
          warehouse_code?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_tracking_events_pallet_id_fkey";
            columns: ["pallet_id"];
            isOneToOne: false;
            referencedRelation: "wh_freight_pallets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_tracking_events_shipment_id_fkey";
            columns: ["shipment_id"];
            isOneToOne: false;
            referencedRelation: "wh_shipments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_tracking_events_warehouse_code_fkey";
            columns: ["warehouse_code"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      wh_transfer_lines: {
        Row: {
          dest_lot_id: string | null;
          id: string;
          item_id: string;
          qty: number;
          transfer_id: string;
        };
        ComputedFields: never;
        Insert: {
          dest_lot_id?: string | null;
          id?: string;
          item_id: string;
          qty: number;
          transfer_id: string;
        };
        Update: {
          dest_lot_id?: string | null;
          id?: string;
          item_id?: string;
          qty?: number;
          transfer_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_transfer_lines_dest_lot_id_fkey";
            columns: ["dest_lot_id"];
            isOneToOne: false;
            referencedRelation: "wh_lots";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_transfer_lines_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "item_master";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_transfer_lines_transfer_id_fkey";
            columns: ["transfer_id"];
            isOneToOne: false;
            referencedRelation: "wh_transfers";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_transfer_picks: {
        Row: {
          bin_id: string;
          created_at: string;
          id: string;
          line_id: string;
          lot_id: string;
          pallet_id: string | null;
          qty: number;
        };
        ComputedFields: never;
        Insert: {
          bin_id: string;
          created_at?: string;
          id?: string;
          line_id: string;
          lot_id: string;
          pallet_id?: string | null;
          qty: number;
        };
        Update: {
          bin_id?: string;
          created_at?: string;
          id?: string;
          line_id?: string;
          lot_id?: string;
          pallet_id?: string | null;
          qty?: number;
        };
        Relationships: [
          {
            foreignKeyName: "wh_transfer_picks_bin_id_fkey";
            columns: ["bin_id"];
            isOneToOne: false;
            referencedRelation: "wh_bins";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_transfer_picks_line_id_fkey";
            columns: ["line_id"];
            isOneToOne: false;
            referencedRelation: "wh_transfer_lines";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_transfer_picks_lot_id_fkey";
            columns: ["lot_id"];
            isOneToOne: false;
            referencedRelation: "wh_lots";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "wh_transfer_picks_pallet_id_fkey";
            columns: ["pallet_id"];
            isOneToOne: false;
            referencedRelation: "wh_pallets";
            referencedColumns: ["id"];
          },
        ];
      };
      wh_transfers: {
        Row: {
          cancel_reason: string | null;
          cancelled_at: string | null;
          cancelled_by: string | null;
          code: string;
          created_at: string;
          created_by: string | null;
          dispatched_at: string | null;
          dispatched_by: string | null;
          from_wh: string;
          id: string;
          note: string | null;
          received_at: string | null;
          received_by: string | null;
          status: string;
          to_wh: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          cancelled_by?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          dispatched_at?: string | null;
          dispatched_by?: string | null;
          from_wh: string;
          id?: string;
          note?: string | null;
          received_at?: string | null;
          received_by?: string | null;
          status?: string;
          to_wh: string;
          updated_at?: string;
        };
        Update: {
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          cancelled_by?: string | null;
          code?: string;
          created_at?: string;
          created_by?: string | null;
          dispatched_at?: string | null;
          dispatched_by?: string | null;
          from_wh?: string;
          id?: string;
          note?: string | null;
          received_at?: string | null;
          received_by?: string | null;
          status?: string;
          to_wh?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "wh_transfers_from_wh_fkey";
            columns: ["from_wh"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
          {
            foreignKeyName: "wh_transfers_to_wh_fkey";
            columns: ["to_wh"];
            isOneToOne: false;
            referencedRelation: "warehouses";
            referencedColumns: ["code"];
          },
        ];
      };
      whitelabel_blocked_terms: {
        Row: {
          created_at: string;
          kind: string;
          note: string | null;
          term: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          kind?: string;
          note?: string | null;
          term: string;
        };
        Update: {
          created_at?: string;
          kind?: string;
          note?: string | null;
          term?: string;
        };
        Relationships: [];
      };
      workspace_tabs: {
        Row: {
          active_id: string | null;
          tabs: NonNullable<Json>;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          active_id?: string | null;
          tabs?: NonNullable<Json>;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          active_id?: string | null;
          tabs?: NonNullable<Json>;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      assistant_queue_view: {
        Row: {
          account_manager_id: string | null;
          assigned_to: string | null;
          buyer_code: string | null;
          country: string | null;
          escalation_id: string | null;
          last_message_at: string;
          low_confidence_turns: number;
          mine: boolean | null;
          org_id: string;
          org_name: string;
          reason: Database["public"]["Enums"]["escalation_reason"] | null;
          requested_at: string | null;
          resolved_at: string | null;
          session_id: string;
          sla_due_at: string | null;
          status: string;
          taken_by_staff_id: string | null;
          ticket_id: string | null;
          title: string | null;
        };
        ComputedFields: never;
        Relationships: [
          {
            foreignKeyName: "assistant_sessions_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "escalations_ticket_id_fkey";
            columns: ["ticket_id"];
            isOneToOne: false;
            referencedRelation: "tickets";
            referencedColumns: ["id"];
          },
        ];
      };
      assistant_session_mine_view: {
        Row: {
          channel: string;
          customer_user_id: string | null;
          ended_at: string | null;
          escalation_id: string | null;
          id: string;
          last_message: string | null;
          last_message_at: string;
          low_confidence_turns: number;
          message_count: number | null;
          org_id: string;
          page_context: string | null;
          started_at: string;
          status: string;
          title: string | null;
        };
        ComputedFields: never;
        Insert: {
          channel?: string | null;
          customer_user_id?: string | null;
          ended_at?: string | null;
          escalation_id?: string | null;
          id?: string | null;
          last_message?: never;
          last_message_at?: string | null;
          low_confidence_turns?: number | null;
          message_count?: never;
          org_id?: string | null;
          page_context?: string | null;
          started_at?: string | null;
          status?: string | null;
          title?: string | null;
        };
        Update: {
          channel?: string | null;
          customer_user_id?: string | null;
          ended_at?: string | null;
          escalation_id?: string | null;
          id?: string | null;
          last_message?: never;
          last_message_at?: string | null;
          low_confidence_turns?: number | null;
          message_count?: never;
          org_id?: string | null;
          page_context?: string | null;
          started_at?: string | null;
          status?: string | null;
          title?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "assistant_sessions_escalation_fk";
            columns: ["escalation_id"];
            isOneToOne: false;
            referencedRelation: "assistant_queue_view";
            referencedColumns: ["escalation_id"];
          },
          {
            foreignKeyName: "assistant_sessions_escalation_fk";
            columns: ["escalation_id"];
            isOneToOne: false;
            referencedRelation: "escalations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "assistant_sessions_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      order_factory: {
        Row: {
          country: string;
          order_id: string;
          province: string | null;
          verified: boolean | null;
        };
        ComputedFields: never;
        Relationships: [];
      };
      pool_pledge_mine_view: {
        Row: {
          address_id: string | null;
          balance_due_at: string | null;
          balance_minor: number | null;
          buyer_user_id: string | null;
          confirmed_at: string | null;
          currency: string;
          deadline_at: string;
          defaulted_at: string | null;
          deposit_minor: number;
          filled_qty: number;
          final_price_minor: number | null;
          id: string;
          joined_at: string;
          order_code: string | null;
          order_id: string | null;
          order_paid_minor: number | null;
          order_status: Database["public"]["Enums"]["order_status"] | null;
          order_total_minor: number | null;
          org_id: string;
          paid_at: string | null;
          pay_source: string;
          pool_code: string;
          pool_id: string;
          pool_price_minor: number | null;
          pool_status: Database["public"]["Enums"]["pool_status"];
          product_id: string;
          product_slug: string;
          product_title: string;
          qty: number;
          reminders_sent: number;
          status: Database["public"]["Enums"]["pledge_status"];
          target_qty: number;
          terms_version_id: string | null;
          updated_at: string;
          withdrawn_at: string | null;
        };
        ComputedFields: never;
        Relationships: [
          {
            foreignKeyName: "pool_pledges_address_id_fkey";
            columns: ["address_id"];
            isOneToOne: false;
            referencedRelation: "addresses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pool_pledges_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "order_factory";
            referencedColumns: ["order_id"];
          },
          {
            foreignKeyName: "pool_pledges_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pool_pledges_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pool_pledges_pool_id_fkey";
            columns: ["pool_id"];
            isOneToOne: false;
            referencedRelation: "pools";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pool_pledges_terms_version_id_fkey";
            columns: ["terms_version_id"];
            isOneToOne: false;
            referencedRelation: "terms_versions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pools_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "pools_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      pool_public_events: {
        Row: {
          body: string | null;
          created_at: string;
          id: number;
          kind: string;
          pool_id: string;
          qty: number | null;
          title: string | null;
        };
        ComputedFields: never;
        Insert: {
          body?: never;
          created_at?: string | null;
          id?: number | null;
          kind?: string | null;
          pool_id?: string | null;
          qty?: number | null;
          title?: never;
        };
        Update: {
          body?: never;
          created_at?: string | null;
          id?: number | null;
          kind?: string | null;
          pool_id?: string | null;
          qty?: number | null;
          title?: never;
        };
        Relationships: [
          {
            foreignKeyName: "pool_events_pool_id_fkey";
            columns: ["pool_id"];
            isOneToOne: false;
            referencedRelation: "pools";
            referencedColumns: ["id"];
          },
        ];
      };
      pool_public_view: {
        Row: {
          buyer_code: string | null;
          country: string | null;
          is_mine: boolean | null;
          joined_at: string;
          pool_id: string;
          qty: number;
          status: Database["public"]["Enums"]["pledge_status"];
        };
        ComputedFields: never;
        Relationships: [
          {
            foreignKeyName: "pool_pledges_pool_id_fkey";
            columns: ["pool_id"];
            isOneToOne: false;
            referencedRelation: "pools";
            referencedColumns: ["id"];
          },
        ];
      };
      product_factory: {
        Row: {
          country: string;
          product_id: string;
          province: string | null;
          verified: boolean | null;
        };
        ComputedFields: never;
        Relationships: [];
      };
      product_images: {
        Row: {
          created_at: string;
          id: string;
          position: number;
          product_id: string;
          sha256: string | null;
          source_file_name: string | null;
          storage_path: string | null;
          url: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string | null;
          id?: string | null;
          position?: number | null;
          product_id?: string | null;
          sha256?: string | null;
          source_file_name?: string | null;
          storage_path?: string | null;
          url?: string | null;
        };
        Update: {
          created_at?: string | null;
          id?: string | null;
          position?: number | null;
          product_id?: string | null;
          sha256?: string | null;
          source_file_name?: string | null;
          storage_path?: string | null;
          url?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "product_media_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "product_factory";
            referencedColumns: ["product_id"];
          },
          {
            foreignKeyName: "product_media_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
        ];
      };
      public_ads: {
        Row: {
          body: string | null;
          headline: string;
          id: string;
          image_url: string | null;
          link: string | null;
          placement: string;
          target_categories: string[] | null;
          target_countries: string[] | null;
        };
        ComputedFields: never;
        Insert: {
          body?: string | null;
          headline?: string | null;
          id?: string | null;
          image_url?: string | null;
          link?: string | null;
          placement?: string | null;
          target_categories?: string[] | null;
          target_countries?: string[] | null;
        };
        Update: {
          body?: string | null;
          headline?: string | null;
          id?: string | null;
          image_url?: string | null;
          link?: string | null;
          placement?: string | null;
          target_categories?: string[] | null;
          target_countries?: string[] | null;
        };
        Relationships: [
          {
            foreignKeyName: "ad_campaigns_placement_fkey";
            columns: ["placement"];
            isOneToOne: false;
            referencedRelation: "ad_placements";
            referencedColumns: ["code"];
          },
        ];
      };
      public_suppliers: {
        Row: {
          code: string;
          country: string;
          id: string;
          province: string | null;
          supplier_type: string | null;
          verified: boolean;
        };
        ComputedFields: never;
        Insert: {
          code?: string | null;
          country?: string | null;
          id?: string | null;
          province?: string | null;
          supplier_type?: string | null;
          verified?: boolean | null;
        };
        Update: {
          code?: string | null;
          country?: string | null;
          id?: string | null;
          province?: string | null;
          supplier_type?: string | null;
          verified?: boolean | null;
        };
        Relationships: [];
      };
      quote_factory: {
        Row: {
          country: string;
          province: string | null;
          quote_id: string;
          verified: boolean | null;
        };
        ComputedFields: never;
        Relationships: [];
      };
      wallets: {
        Row: {
          account_id: string;
          balance_minor: number | null;
          currency: string;
          org_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          account_id?: string | null;
          balance_minor?: never;
          currency?: string | null;
          org_id?: string | null;
        };
        Update: {
          account_id?: string | null;
          balance_minor?: never;
          currency?: string | null;
          org_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "ledger_accounts_org_id_fkey";
            columns: ["org_id"];
            isOneToOne: false;
            referencedRelation: "organizations";
            referencedColumns: ["id"];
          },
        ];
      };
      warehouse_shipments: {
        Row: {
          address_line1: string | null;
          address_line2: string | null;
          carrier_code: string;
          city: string | null;
          code: string;
          country: string | null;
          created_at: string;
          division: string;
          eta: string | null;
          id: string;
          items: string;
          label_url: string | null;
          last_event_at: string | null;
          order_code: string;
          parcels: number | null;
          postal_code: string | null;
          quantity: number;
          region: string | null;
          status: Database["public"]["Enums"]["shipment_status"];
          tracking_no: string | null;
          weight_kg: number | null;
        };
        ComputedFields: never;
        Relationships: [
          {
            foreignKeyName: "shipments_carrier_code_fkey";
            columns: ["carrier_code"];
            isOneToOne: false;
            referencedRelation: "carriers";
            referencedColumns: ["code"];
          },
        ];
      };
    };
    Functions: {
      _archive_supplier_products: { Args: { p_reason: string; p_supplier: string }; Returns: Json };
      _is_definer_ctx: { Args: Record<PropertyKey, never>; Returns: boolean };
      _issue_order_qc_report_internal: {
        Args: { p_document_id: string; p_order: string; p_window_days?: number };
        Returns: Json;
      };
      accept_order_for_payment: { Args: { p_order: string }; Returns: Json };
      acct_code: { Args: { p_base: string; p_currency: string }; Returns: string };
      activate_duty_rate_version: { Args: { p_version_id: string }; Returns: Json };
      activate_fee_version: { Args: { p_fee_version_id: string; p_note?: string }; Returns: Json };
      activate_my_dropship: { Args: Record<PropertyKey, never>; Returns: Json };
      add_request_file: {
        Args: {
          p_file_kind: string;
          p_id: string;
          p_kind: string;
          p_name: string;
          p_path: string;
          p_size: number;
        };
        Returns: string;
      };
      admin_brand_projects: {
        Args: { p_id?: string; p_status?: string };
        Returns: {
          bulk_country: string;
          closed_from: string;
          colours: string;
          company: string;
          created_at: string;
          id: string;
          logo_paths: string[];
          manager_id: string;
          manager_name: string;
          markets: string[];
          method: string;
          note: string;
          org_id: string;
          packaging: string;
          paid: boolean;
          product_id: string;
          product_link: string;
          product_slug: string;
          product_title: string;
          quantity: number;
          ref: string;
          status: string;
          status_changed_at: string;
          stock_destination: string;
          stores: string[];
        }[];
      };
      admin_end_sessions: { Args: { p_reason?: string; p_user: string }; Returns: number };
      admin_geography: {
        Args: Record<PropertyKey, never>;
        Returns: {
          country: string;
          currency: string;
          customers: number;
          gmv_cents: number;
          not_started: number;
          orders: number;
          pending: number;
          rejected: number;
          verified: number;
        }[];
      };
      admin_ledger_check: {
        Args: Record<PropertyKey, never>;
        Returns: {
          currency: string;
          journals: number;
          total_credit: number;
          total_debit: number;
          unbalanced_journals: number;
        }[];
      };
      admin_reset_2fa: { Args: { p_reason?: string; p_user: string }; Returns: number };
      admin_revenue_by_stream: {
        Args: { p_from?: string; p_to?: string };
        Returns: {
          credit_cents: number;
          currency: string;
          debit_cents: number;
          month: string;
          net_cents: number;
          net_converted_minor: number;
          stream: string;
        }[];
      };
      admin_set_wallet_credit: {
        Args: { p_currency?: string; p_limit_minor: number; p_note?: string; p_org: string };
        Returns: undefined;
      };
      admin_set_wallet_credit_default: {
        Args: { p_amount_minor: number; p_currency: string; p_verified_only: boolean };
        Returns: undefined;
      };
      admin_staff_security: {
        Args: Record<PropertyKey, never>;
        Returns: {
          active_sessions: number;
          banned_until: string;
          email: string;
          email_confirmed: boolean;
          invited_at: string;
          last_sign_in_at: string;
          locked_until: string;
          totp_factors: number;
          user_id: string;
        }[];
      };
      admin_unlock_account: { Args: { p_email: string }; Returns: undefined };
      admin_wallet_balances: {
        Args: Record<PropertyKey, never>;
        Returns: {
          balance_cents: number;
          country: string;
          currency: string;
          kyc_status: Database["public"]["Enums"]["kyc_status"];
          last_activity: string;
          org_id: string;
          org_name: string;
        }[];
      };
      admin_wallet_credit_overview: {
        Args: Record<PropertyKey, never>;
        Returns: {
          available_minor: number;
          balance_minor: number;
          country: string;
          credit_limit_minor: number;
          currency: string;
          kyc_status: Database["public"]["Enums"]["kyc_status"];
          note: string;
          org_id: string;
          org_name: string;
          override_currency: string;
          override_minor: number;
        }[];
      };
      api_approve_quote: {
        Args: { p_org: string; p_quote: string; p_terms_version?: string };
        Returns: Json;
      };
      api_request_service: {
        Args: {
          p_details: Json;
          p_idem?: string;
          p_org: string;
          p_product?: string;
          p_service: string;
        };
        Returns: string;
      };
      api_submit_rfq: {
        Args: {
          p_destination_city?: string;
          p_destination_country?: string;
          p_details: string;
          p_idem?: string;
          p_incoterm?: string;
          p_org: string;
          p_product?: string;
          p_quantity: number;
          p_target_price_cents?: number;
          p_title: string;
        };
        Returns: string;
      };
      app_trace_id: { Args: Record<PropertyKey, never>; Returns: string };
      apply_currency_switch: { Args: { p_id: string }; Returns: undefined };
      approve_currency_switch: { Args: { p_id: string }; Returns: undefined };
      approve_customs_policy: { Args: { p_id: string }; Returns: Json };
      approve_quote: { Args: { p_quote: string; p_terms_version?: string }; Returns: Json };
      approve_rate_card_import: { Args: { p_id: string }; Returns: Json };
      approve_restore: { Args: { p_id: string }; Returns: undefined };
      archive_supplier: { Args: { p_reason?: string; p_supplier: string }; Returns: Json };
      assert_dropship_new_activity: { Args: { p_org_id?: string }; Returns: string };
      assert_org_kyc_verified: { Args: { p_action?: string; p_org: string }; Returns: undefined };
      assign_account_manager: { Args: { p_org: string; p_reason?: string }; Returns: string };
      assistant_feedback_set: {
        Args: { p_message: string; p_note?: string; p_thumbs_up: boolean };
        Returns: undefined;
      };
      assistant_metrics: { Args: { p_from?: string; p_to?: string }; Returns: Json };
      assistant_org_wallets: {
        Args: { p_org: string };
        Returns: {
          balance_minor: number;
          currency: string;
        }[];
      };
      assistant_people: {
        Args: { p_ids: string[] };
        Returns: {
          full_name: string;
          id: string;
          out_of_office: boolean;
          team: string;
          title: string;
        }[];
      };
      assistant_staff_can: { Args: { p_org: string }; Returns: boolean };
      assistant_staff_workload: {
        Args: Record<PropertyKey, never>;
        Returns: {
          customers: number;
          email: string;
          full_name: string;
          id: string;
          open_escalations: number;
          out_of_office: boolean;
          roles: string[];
          team: string;
          title: string;
        }[];
      };
      audit: {
        Args: {
          p_action: string;
          p_after?: Json;
          p_before?: Json;
          p_org: string;
          p_ref_id: string;
          p_ref_type: string;
          p_service: string;
        };
        Returns: undefined;
      };
      auth_audit: {
        Args: { p_action: string; p_details?: Json; p_ip?: string; p_ua?: string; p_user: string };
        Returns: undefined;
      };
      auth_lock_status: { Args: { p_email: string }; Returns: Json };
      auth_rate_hit: {
        Args: { p_bucket: string; p_limit?: number; p_window_s?: number };
        Returns: Json;
      };
      auth_record_failure: {
        Args: { p_email: string; p_ip?: string; p_kind: string; p_ua?: string };
        Returns: Json;
      };
      auth_record_success: { Args: { p_email: string }; Returns: undefined };
      backup_mark_expired: { Args: { p_ids: string[] }; Returns: number };
      backup_overdue: { Args: Record<PropertyKey, never>; Returns: boolean };
      backup_report: {
        Args: {
          p_checksum_ok?: boolean;
          p_code: string;
          p_error?: string;
          p_files?: Json;
          p_github_run_id?: string;
          p_includes?: Json;
          p_location?: string;
          p_manifest?: Json;
          p_migration_version?: string;
          p_progress?: number;
          p_retention_class?: string;
          p_size_bytes?: number;
          p_status: string;
          p_trigger?: string;
        };
        Returns: string;
      };
      backup_retention_plan: {
        Args: Record<PropertyKey, never>;
        Returns: {
          code: string;
          id: string;
          location: string;
        }[];
      };
      brand_project_history: {
        Args: { p_id: string };
        Returns: {
          actor: string;
          at: string;
          from_status: string;
          reason: string;
          to_status: string;
        }[];
      };
      brand_project_paid: { Args: { p_id: string }; Returns: boolean };
      c0_connector_health: { Args: Record<PropertyKey, never>; Returns: Json };
      c0_csv_orders_import: {
        Args: {
          p_file_name: string;
          p_file_sha: string;
          p_orders: Json;
          p_parse_errors: Json;
          p_total_rows: number;
        };
        Returns: Json;
      };
      c0_customs_problem: {
        Args: { p_code: string; p_message: string; p_sku: string };
        Returns: Json;
      };
      c0_file_page: { Args: Record<PropertyKey, never>; Returns: Json };
      c0_platforms: { Args: { p_kind: string }; Returns: string[] };
      c0_product_feed: { Args: Record<PropertyKey, never>; Returns: Json };
      c0_request_platform: { Args: { p_name: string; p_platform: string }; Returns: Json };
      c0_store_link_result: {
        Args: { p_host: string; p_outcome: string; p_platform: string };
        Returns: Json;
      };
      c0_tracking_export: { Args: { p_from: string; p_to: string }; Returns: Json };
      c0_tracking_name_save: {
        Args: {
          p_carrier: string;
          p_company: string;
          p_note: string;
          p_platform: string;
          p_url_template: string;
          p_use_branded_link: boolean;
        };
        Returns: Json;
      };
      c1_active_connection: { Args: { p_channel: string; p_org: string }; Returns: string };
      c1_connection_disconnect: { Args: { p_id: string; p_reason: string }; Returns: Json };
      c1_connection_record_sync: {
        Args: { p_id: string; p_kind: string; p_ok: boolean; p_summary: string };
        Returns: undefined;
      };
      c1_connection_set_status: {
        Args: { p_id: string; p_reason: string; p_status: string };
        Returns: Json;
      };
      c1_connection_upsert: {
        Args: {
          p_currency: string;
          p_external_store_id: string;
          p_org: string;
          p_platform: string;
          p_scopes: string[];
          p_shop_domain: string;
          p_shop_name: string;
          p_store_url: string;
        };
        Returns: string;
      };
      c1_pull_targets: {
        Args: { p_limit: number; p_platforms: string[] };
        Returns: {
          id: string;
          last_sync_at: string;
          org_id: string;
          platform: string;
          shop_domain: string;
          store_url: string;
        }[];
      };
      c1_task_claim: {
        Args: { p_limit: number };
        Returns: {
          action: string;
          attempts: number;
          channel: string;
          detail: Json;
          external_order_id: string;
          external_order_name: string;
          id: string;
          order_number: string;
          org_id: string;
          store_connection_id: string;
          store_order_id: string;
        }[];
      };
      c1_task_done: { Args: { p_error: string; p_id: string; p_ok: boolean }; Returns: Json };
      c1_task_retry: { Args: { p_id: string }; Returns: Json };
      c1_webhook_claim: {
        Args: { p_limit: number };
        Returns: {
          attempts: number;
          id: string;
          org_id: string;
          payload: Json;
          source: string;
          store_connection_id: string;
          topic: string;
        }[];
      };
      c1_webhook_done: { Args: { p_error: string; p_id: string }; Returns: undefined };
      c1_webhook_receive: {
        Args: {
          p_connection: string;
          p_event_id: string;
          p_payload: Json;
          p_platform: string;
          p_signature_ok: boolean;
          p_topic: string;
        };
        Returns: Json;
      };
      c2_connect_claim: { Args: { p_platform: string; p_state: string }; Returns: Json };
      c2_connect_start: {
        Args: { p_platform: string; p_shop_domain: string; p_store_url: string };
        Returns: Json;
      };
      c2_connection_set_webhooks: { Args: { p_id: string; p_ids: string[] }; Returns: undefined };
      c2b_push_claim: {
        Args: { p_limit: number; p_platforms: string[]; p_worker: string };
        Returns: Json[];
      };
      c2b_stock_done: { Args: { p_items: Json }; Returns: Json };
      c2b_stock_targets: {
        Args: { p_limit: number; p_platforms: string[] };
        Returns: {
          label: string;
          org_id: string;
          platform: string;
          product_gid: string;
          product_id: string;
          product_link_id: string;
          store_connection_id: string;
          variant_gid: string;
          variant_id: string;
        }[];
      };
      c4_carrier_check_record: {
        Args: { p_account: string; p_message: string; p_ok: boolean };
        Returns: Json;
      };
      c4_commercial_invoice: { Args: { p_shipment: string }; Returns: Json };
      c5_carrier_error_record: {
        Args: { p_account: string; p_message: string };
        Returns: undefined;
      };
      c5_connection_retry_check: { Args: { p_id: string }; Returns: Json };
      c5_health_connectors: { Args: Record<PropertyKey, never>; Returns: Json };
      c5_notify_merchant: { Args: { p_connection: string }; Returns: Json };
      c6_engine_run: { Args: Record<PropertyKey, never>; Returns: Json };
      c6_engine_status: { Args: Record<PropertyKey, never>; Returns: Json };
      c6_fx_record: { Args: { p_date: string; p_rates: Json; p_source: string }; Returns: Json };
      c6_reprice_org: { Args: { p_org: string }; Returns: Json };
      c6_repush: {
        Args: { p_link: string; p_overrides: Json; p_reason: string; p_status: string };
        Returns: string;
      };
      calc_billed_weight_g: {
        Args: { p_divisor?: number; p_item_id: string; p_step_g?: number };
        Returns: number;
      };
      can: { Args: { p_action: string; p_area: string }; Returns: boolean };
      cancel_currency_switch: { Args: { p_id: string; p_reason?: string }; Returns: undefined };
      cancel_pool: { Args: { p_pool: string; p_reason: string }; Returns: number };
      cancel_restore: { Args: { p_id: string; p_reason?: string }; Returns: undefined };
      cancel_store_order: { Args: { p_reason: string; p_store_order_id: string }; Returns: Json };
      capture_hold: {
        Args: { p_amount_cents?: number; p_hold: string; p_stream?: string };
        Returns: undefined;
      };
      cash_account: { Args: { p_currency?: string }; Returns: string };
      change_hs_type_heading: { Args: { p_heading: string; p_type: string }; Returns: Json };
      checkout_pay_later: {
        Args: {
          p_amount_cents: number;
          p_currency?: string;
          p_idempotency_key?: string;
          p_org: string;
          p_service: string;
          p_target_id: string;
          p_target_type: string;
        };
        Returns: Json;
      };
      claim_outbox_events: {
        Args: { p_lease_seconds?: number; p_limit?: number };
        Returns: {
          aggregate_id: string | null;
          aggregate_type: string;
          attempts: number;
          available_at: string;
          created_at: string;
          event_type: string;
          id: string;
          last_error: string | null;
          payload: NonNullable<Json>;
          status: string;
          trace_id: string | null;
          txid: number | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "outbox_events";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      commit_import_run: {
        Args: { p_actor?: string; p_canonical?: string; p_run: string };
        Returns: Json;
      };
      complete_onboarding: {
        Args: {
          p_business_type: string;
          p_city?: string;
          p_company: string;
          p_country: string;
          p_full_name: string;
          p_phone: string;
        };
        Returns: string;
      };
      compute_uae_vat: {
        Args: { p_entity: string; p_org: string; p_subtotal_cents: number };
        Returns: {
          applies: boolean;
          buyer_country: string;
          total_cents: number;
          trn: string;
          vat_cents: number;
          vat_label: string;
          vat_rate_bp: number;
        }[];
      };
      confirm_aggregator_webhook: {
        Args: {
          p_amount_cents: number;
          p_checkout_id: string;
          p_currency: string;
          p_event_id: string;
          p_event_type: string;
          p_payload?: Json;
          p_provider: string;
          p_provider_customer_id?: string;
          p_provider_payment_id?: string;
          p_provider_payment_method_id?: string;
        };
        Returns: Json;
      };
      confirm_bank_transfer: {
        Args: {
          p_amount_received_cents: number;
          p_bank_ref: string;
          p_note?: string;
          p_reason?: string;
          p_reason_text?: string;
          p_topup: string;
        };
        Returns: string;
      };
      confirm_hs_type: { Args: { p_type: string }; Returns: Json };
      confirm_order_conformity: { Args: { p_order: string }; Returns: Json };
      confirm_pool_deposit: {
        Args: { p_pledge: string; p_provider_event?: string };
        Returns: undefined;
      };
      confirm_topup: { Args: { p_provider_event?: string; p_topup: string }; Returns: undefined };
      convert_amount: {
        Args: { p_amount: number; p_from: string; p_fx_rate_id?: string; p_to: string };
        Returns: number;
      };
      core_approve_quote: {
        Args: { p_org: string; p_quote: string; p_source?: string; p_terms_version: string };
        Returns: Json;
      };
      core_request_service: {
        Args: {
          p_actor: string;
          p_details: Json;
          p_idem: string;
          p_org: string;
          p_product: string;
          p_service: string;
          p_source?: string;
        };
        Returns: string;
      };
      core_submit_rfq: {
        Args: {
          p_actor: string;
          p_destination_city: string;
          p_destination_country: string;
          p_details: string;
          p_idem: string;
          p_incoterm: string;
          p_needed_by?: string;
          p_org: string;
          p_product: string;
          p_quantity: number;
          p_source?: string;
          p_target_price_minor: number;
          p_title: string;
        };
        Returns: string;
      };
      create_b2b_shipment: {
        Args: {
          p_bl_consignee?: string;
          p_bl_number?: string;
          p_bl_type?: string;
          p_carrier_code: string;
          p_currency?: string;
          p_label_url: string;
          p_order: string;
          p_parcels: number;
          p_rate_cents: number;
          p_service_code: string;
          p_tracking_no: string;
          p_weight_kg: number;
        };
        Returns: Json;
      };
      create_brand_project: { Args: { p: Json }; Returns: Json };
      create_dropship_product_request: {
        Args: {
          p_category?: string;
          p_idem?: string;
          p_images?: string[];
          p_monthly_volume_band?: string;
          p_notes?: string;
          p_product_link?: string;
          p_ship_to_countries?: string[];
          p_target_landed_cents?: number;
          p_title: string;
          p_wants_brand?: boolean;
        };
        Returns: Json;
      };
      create_dropship_sample_order: {
        Args: {
          p_buyer_name: string;
          p_buyer_phone: string;
          p_destination_country: string;
          p_idempotency_key: string;
          p_incoterm?: string;
          p_is_test?: boolean;
          p_qty: number;
          p_shipping_address: Json;
          p_shipping_method: string;
          p_variant_id: string;
        };
        Returns: Json;
      };
      create_dropship_store_order: {
        Args: {
          p_buyer_currency: string;
          p_buyer_name: string;
          p_buyer_phone: string;
          p_channel: string;
          p_destination_country: string;
          p_external_order_id: string;
          p_external_order_name: string;
          p_fx_rate_to_usd: number;
          p_incoterm: string;
          p_is_test?: boolean;
          p_lines: Json;
          p_org_id: string;
          p_shipping_address: Json;
          p_shipping_method: string;
        };
        Returns: Json;
      };
      create_duty_rate_version: { Args: { p_entries?: Json; p_note?: string }; Returns: string };
      create_escrow_hold_internal: {
        Args: {
          p_amount_cents: number;
          p_checkout_id?: string;
          p_currency: string;
          p_division: string;
          p_funding_method: string;
          p_idempotency_key: string;
          p_org: string;
          p_service: string;
          p_target_id: string;
          p_target_type: string;
        };
        Returns: string;
      };
      create_payment_checkout: {
        Args: {
          p_base_amount_cents: number;
          p_currency?: string;
          p_idempotency_key?: string;
          p_method_kind?: string;
          p_org: string;
          p_payment_option: string;
          p_preferred_provider?: string;
          p_save_payment_method?: boolean;
          p_service: string;
          p_target_id: string;
          p_target_type: string;
        };
        Returns: Json;
      };
      create_store_order_shipment: {
        Args: {
          p_carrier_code: string;
          p_rate_cents?: number;
          p_service_code?: string;
          p_status?: Database["public"]["Enums"]["shipment_status"];
          p_store_order_id: string;
          p_tracking_no?: string;
          p_weight_kg?: number;
        };
        Returns: Json;
      };
      create_ticket: {
        Args: {
          p_attachments?: Json;
          p_body: string;
          p_category: string;
          p_order?: string;
          p_priority?: string;
          p_subject: string;
        };
        Returns: string;
      };
      currency_switch_impact: { Args: { p_to: string }; Returns: Json };
      current_fx_rate_id: { Args: Record<PropertyKey, never>; Returns: string };
      current_legal_entity_id: { Args: { p_at?: string }; Returns: string };
      current_platform_currency: { Args: Record<PropertyKey, never>; Returns: string };
      current_service_price: { Args: { p_code: string; p_currency?: string }; Returns: number };
      deactivate_shipping_rate_card: {
        Args: { p_rate_card_id: string; p_reason?: string };
        Returns: undefined;
      };
      decide_approval: {
        Args: { p_decision: string; p_id: string; p_note?: string };
        Returns: undefined;
      };
      decide_customer_credit_terms: {
        Args: { p_approve: boolean; p_note?: string; p_terms_id: string };
        Returns: Json;
      };
      decide_dropship_access_request: {
        Args: { p_decision: string; p_reason: string; p_request_id: string };
        Returns: Json;
      };
      decide_escrow_hold_approval: {
        Args: { p_approval_id: string; p_approve: boolean; p_note?: string };
        Returns: Json;
      };
      decide_finance_approval: {
        Args: { p_approve: boolean; p_id: string; p_note?: string };
        Returns: undefined;
      };
      decide_import_review: {
        Args: { p_item: string; p_note?: string; p_status: string };
        Returns: undefined;
      };
      decline_dropship_product_request: {
        Args: { p_reason: string; p_rfq_id: string };
        Returns: Json;
      };
      default_pledge: { Args: { p_pledge: string }; Returns: undefined };
      default_warehouse_code: { Args: Record<PropertyKey, never>; Returns: string };
      delete_company_bank_account: { Args: { p_id: string }; Returns: undefined };
      delete_duty_rate_entry: { Args: { p_entry_id: string }; Returns: undefined };
      delete_rate_card_import: { Args: { p_id: string }; Returns: undefined };
      delete_supplier: { Args: { p_confirm_code: string; p_supplier: string }; Returns: Json };
      delete_view: { Args: { p_id: string }; Returns: boolean };
      distributor_restricted: { Args: Record<PropertyKey, never>; Returns: boolean };
      division_code_for_service: { Args: { p: string }; Returns: string };
      division_id_of: { Args: { p_code: string }; Returns: string };
      division_of_audit: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["audit_log"]["Row"],
            Database["public"]["Tables"]["audit_log"]["ComputedFields"]
          >;
        };
        Returns: string;
      };
      division_of_document: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["documents"]["Row"],
            Database["public"]["Tables"]["documents"]["ComputedFields"]
          >;
        };
        Returns: string;
      };
      division_of_journal: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["journals"]["Row"],
            Database["public"]["Tables"]["journals"]["ComputedFields"]
          >;
        };
        Returns: string;
      };
      division_of_notification: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["notifications"]["Row"],
            Database["public"]["Tables"]["notifications"]["ComputedFields"]
          >;
        };
        Returns: string;
      };
      division_of_order: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["orders"]["Row"],
            Database["public"]["Tables"]["orders"]["ComputedFields"]
          >;
        };
        Returns: string;
      };
      division_of_payment: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["payments"]["Row"],
            Database["public"]["Tables"]["payments"]["ComputedFields"]
          >;
        };
        Returns: string;
      };
      division_of_proforma: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["proforma_invoices"]["Row"],
            Database["public"]["Tables"]["proforma_invoices"]["ComputedFields"]
          >;
        };
        Returns: string;
      };
      division_of_quote: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["quotes"]["Row"],
            Database["public"]["Tables"]["quotes"]["ComputedFields"]
          >;
        };
        Returns: string;
      };
      division_of_rfq: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["rfqs"]["Row"],
            Database["public"]["Tables"]["rfqs"]["ComputedFields"]
          >;
        };
        Returns: string;
      };
      division_of_service_request: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["service_requests"]["Row"],
            Database["public"]["Tables"]["service_requests"]["ComputedFields"]
          >;
        };
        Returns: string;
      };
      division_of_shipment: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["shipments"]["Row"],
            Database["public"]["Tables"]["shipments"]["ComputedFields"]
          >;
        };
        Returns: string;
      };
      division_of_wallet_hold: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["wallet_holds"]["Row"],
            Database["public"]["Tables"]["wallet_holds"]["ComputedFields"]
          >;
        };
        Returns: string;
      };
      division_report: {
        Args: { p_from?: string; p_include_test?: boolean; p_to?: string };
        Returns: {
          deposits_by_currency: Json;
          deposits_converted_minor: number;
          division_code: string;
          division_name: string;
          line: string;
          open_detail: Json;
          open_work: number;
          orders_by_currency: Json;
          orders_converted_minor: number;
          orders_count: number;
          pipeline_by_currency: Json;
          pipeline_converted_minor: number;
          pipeline_count: number;
          revenue_by_currency: Json;
          revenue_converted_minor: number;
          sort_order: number;
        }[];
      };
      division_unplaced: {
        Args: Record<PropertyKey, never>;
        Returns: {
          reason: string;
          rows: number;
          table_name: string;
        }[];
      };
      dropship_can_edit: { Args: { p_division: string }; Returns: boolean };
      dropship_can_see_costs: { Args: { p_division?: string }; Returns: boolean };
      dropship_data_completeness: { Args: Record<PropertyKey, never>; Returns: Json };
      dropship_feature_on: { Args: { p_key: string }; Returns: boolean };
      dropship_merchant_any_org: { Args: Record<PropertyKey, never>; Returns: string };
      dropship_merchant_org: { Args: Record<PropertyKey, never>; Returns: string };
      dropship_product_supplier_eligible: {
        Args: {
          p_product: Omit<
            Database["public"]["Tables"]["dropship_products"]["Row"],
            Database["public"]["Tables"]["dropship_products"]["ComputedFields"]
          >;
        };
        Returns: boolean;
      };
      dropship_rate_estimate: {
        Args: {
          p_country: string;
          p_method: string;
          p_unit_cost_cents: number;
          p_weight_g: number;
        };
        Returns: Json;
      };
      dropship_sourcing_links: {
        Args: { p_product_ids?: string[] };
        Returns: {
          product_id: string;
          sourcing_product_id: string;
          sourcing_sku: string;
          sourcing_title: string;
          supplier_code: string;
          supplier_id: string;
          supplier_model: string;
          supplier_name: string;
          supplier_product_id: string;
          supplier_verified: boolean;
          unit_cost_cents: number;
          variant_id: string;
        }[];
      };
      dropship_whitelabel_hits: {
        Args: { p_texts: string[] };
        Returns: {
          matched_term: string;
          source_kind: string;
        }[];
      };
      ds_active_connection: {
        Args: { p_org: string };
        Returns: {
          connected_at: string | null;
          created_at: string;
          detected_platform: string | null;
          disconnected_at: string | null;
          division_id: string;
          external_store_id: string | null;
          fulfillment_service_id: string | null;
          id: string;
          last_error: string | null;
          last_error_at: string | null;
          last_sync_at: string | null;
          octopus_location_id: string | null;
          org_id: string;
          platform: string;
          remote_webhook_ids: string[] | null;
          scopes: string[] | null;
          shop_currency: string | null;
          shop_domain: string;
          shop_name: string | null;
          status: string;
          status_reason: string | null;
          store_url: string | null;
          updated_at: string;
        };
        SetofOptions: {
          from: "*";
          to: "store_connections";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      ds_assert_role: { Args: { p_action: string; p_org: string }; Returns: undefined };
      ds_bands_problem: { Args: { p_bands: Json }; Returns: string };
      ds_billing_charge: { Args: { p_org: string }; Returns: Json };
      ds_billing_choose_plan: { Args: { p_code: string }; Returns: Json };
      ds_billing_ensure: {
        Args: { p_org: string };
        Returns: {
          cancelled_at: string | null;
          channel: string;
          created_at: string;
          current_period_end: string | null;
          current_period_start: string | null;
          grace_ends_at: string | null;
          last_charge_error: string | null;
          orders_limit_month: string | null;
          org_id: string;
          paused_at: string | null;
          plan_approved_at: string | null;
          plan_approved_user: string | null;
          plan_code: string | null;
          status: string;
          trial_days_left_at_stop: number | null;
          trial_ends_at: string | null;
          trial_started_at: string | null;
          trial_used: boolean;
          updated_at: string;
        };
        SetofOptions: {
          from: "*";
          to: "dropship_plan_subscriptions";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      ds_billing_jobs: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_billing_page: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_billing_start_trials: { Args: Record<PropertyKey, never>; Returns: number };
      ds_billing_stop_all: { Args: Record<PropertyKey, never>; Returns: number };
      ds_brand_for_org: { Args: { p_org: string }; Returns: Json };
      ds_branding_set_logo: { Args: { p_path: string }; Returns: Json };
      ds_channel_action: { Args: { p_action: string; p_channel: string }; Returns: undefined };
      ds_channel_settings_save: { Args: { p: Json; p_channel: string }; Returns: Json };
      ds_channel_waitlist: { Args: { p_channel: string; p_join: boolean }; Returns: Json };
      ds_channels_page: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_close_dropshipping: { Args: { p_confirm: string }; Returns: Json };
      ds_currency_exponent: { Args: { p_currency: string }; Returns: number };
      ds_dashboard: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_default_method: { Args: { p_org: string }; Returns: string };
      ds_doc_link: { Args: { p_doc: string; p_product: string }; Returns: Json };
      ds_doc_path: { Args: { p_doc: string }; Returns: string };
      ds_doc_register: { Args: { p: Json }; Returns: Json };
      ds_doc_set_status: {
        Args: { p_doc: string; p_note: string; p_status: string };
        Returns: Json;
      };
      ds_docs_page: { Args: { p_q: string; p_status: string }; Returns: Json };
      ds_duty_mode: { Args: { p_country: string; p_org: string }; Returns: string };
      ds_export_rows: { Args: { p_kind: string }; Returns: Json };
      ds_feature_guard: { Args: { p_key: string }; Returns: undefined };
      ds_fmt_money: { Args: { p_currency: string; p_minor: number }; Returns: string };
      ds_fx_for: { Args: { p_currency: string }; Returns: Json };
      ds_health_dead_letter: {
        Args: { p_id: string; p_kind: string; p_reason: string };
        Returns: Json;
      };
      ds_health_notify_merchant: { Args: { p_connection: string }; Returns: Json };
      ds_health_page: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_health_retry: { Args: { p_id: string; p_kind: string }; Returns: Json };
      ds_import_add: { Args: { p_product_ids: string[] }; Returns: Json };
      ds_import_apply_rule: { Args: { p_product_ids: string[] }; Returns: Json };
      ds_import_bulk_add: { Args: { p_lines: Json }; Returns: Json };
      ds_import_list: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_import_remove: { Args: { p_product_ids: string[] }; Returns: Json };
      ds_job_json: {
        Args: {
          p_job: Omit<
            Database["public"]["Tables"]["dropship_push_jobs"]["Row"],
            Database["public"]["Tables"]["dropship_push_jobs"]["ComputedFields"]
          >;
        };
        Returns: Json;
      };
      ds_listing_get: { Args: { p_product_id: string }; Returns: Json };
      ds_listing_save: { Args: { p_listing: Json; p_product_id: string }; Returns: Json };
      ds_listing_state: {
        Args: { p_org: string; p_product_id: string; p_with_quotes?: boolean };
        Returns: Json;
      };
      ds_main_market: { Args: { p_org: string }; Returns: string };
      ds_notification_prefs_save: { Args: { p_prefs: Json }; Returns: Json };
      ds_notify: {
        Args: {
          p_body: string;
          p_dedupe: string;
          p_event: string;
          p_link: string;
          p_org: string;
          p_title: string;
        };
        Returns: undefined;
      };
      ds_order_address_core: {
        Args: { p_address: Json; p_so: string; p_source: string };
        Returns: Json;
      };
      ds_order_address_problem: { Args: { p_addr: Json; p_country: string }; Returns: string };
      ds_order_autopay_waiting: { Args: Record<PropertyKey, never>; Returns: number };
      ds_order_buyer_short: { Args: { p_name: string }; Returns: string };
      ds_order_cancel: { Args: { p_id: string; p_reason?: string }; Returns: Json };
      ds_order_cancel_core: {
        Args: { p_reason: string; p_so: string; p_source: string };
        Returns: Json;
      };
      ds_order_channel_address: {
        Args: { p_address: Json; p_channel: string; p_external_order_id: string; p_org: string };
        Returns: Json;
      };
      ds_order_channel_cancel: {
        Args: { p_channel: string; p_external_order_id: string; p_org: string; p_reason: string };
        Returns: Json;
      };
      ds_order_channel_task: {
        Args: { p_action: string; p_channel: string; p_detail?: Json; p_org: string; p_so: string };
        Returns: undefined;
      };
      ds_order_charge: { Args: { p_ids: string[]; p_option?: string }; Returns: Json };
      ds_order_charge_core: {
        Args: { p_mode: string; p_option: string; p_so: string };
        Returns: Json;
      };
      ds_order_detail_events: { Args: { p_so: string }; Returns: Json };
      ds_order_err: { Args: { p_msg: string }; Returns: Json };
      ds_order_event: {
        Args: {
          p_amount?: number;
          p_body?: string;
          p_kind: string;
          p_org: string;
          p_so: string;
          p_title: string;
        };
        Returns: undefined;
      };
      ds_order_expire_due: { Args: Record<PropertyKey, never>; Returns: number };
      ds_order_expiry_days: { Args: Record<PropertyKey, never>; Returns: number };
      ds_order_held_cents: { Args: { p_org: string }; Returns: number };
      ds_order_intake: { Args: { p_channel: string; p_order: Json; p_org: string }; Returns: Json };
      ds_order_intake_core: {
        Args: { p_channel: string; p_order: Json; p_org: string; p_test: boolean };
        Returns: Json;
      };
      ds_order_jobs: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_order_own: {
        Args: { p_so: string };
        Returns: {
          actual_pack_weight_g: number | null;
          billed_weight_g: number | null;
          buyer_currency: string;
          buyer_name: string;
          buyer_phone: string | null;
          cancel_reason: string | null;
          cancelled_at: string | null;
          channel: string;
          created_at: string;
          created_by: string | null;
          delivered_at: string | null;
          destination_country: string;
          division_id: string;
          duties_cents: number | null;
          duty_rate_version_id: string | null;
          escrow_hold_id: string | null;
          external_order_id: string | null;
          external_order_name: string | null;
          fee_version_id: string | null;
          fx_rate_to_usd: number | null;
          hold_reason: string | null;
          id: string;
          incoterm: string;
          is_test: boolean;
          kind: string;
          merchant_status: string;
          order_number: string;
          org_id: string;
          payment_state: string;
          processing_cents: number;
          product_cents: number;
          shipping_address: NonNullable<Json>;
          shipping_cents: number;
          shipping_method: string;
          shipping_rate_card_id: string | null;
          staff_stage: string;
          subtotal_cents: number | null;
          total_cents: number | null;
          trace_id: string | null;
          updated_at: string;
          vat_cents: number;
          vat_label: string | null;
          vat_rate_bp: number;
          wallet_hold_id: string | null;
        };
        SetofOptions: {
          from: "*";
          to: "store_orders";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      ds_order_packing_started: { Args: { p_so: string }; Returns: boolean };
      ds_order_pay_later_ok: { Args: { p_org: string }; Returns: boolean };
      ds_order_set_hold: {
        Args: { p_code: string; p_message: string; p_so: string };
        Returns: undefined;
      };
      ds_order_settings_save: {
        Args: { p_auto_pay: boolean; p_payment_mode: string };
        Returns: Json;
      };
      ds_order_stock_short: { Args: { p_so: string }; Returns: boolean };
      ds_order_try_auto: { Args: { p_so: string }; Returns: Json };
      ds_order_update_address: { Args: { p_address: Json; p_id: string }; Returns: Json };
      ds_order_usd: { Args: { p_cents: number }; Returns: string };
      ds_orders_page: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_org_read: { Args: Record<PropertyKey, never>; Returns: string };
      ds_packaging_extra_cents: { Args: { p_org: string }; Returns: number };
      ds_packing_get: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_packing_save: { Args: { p: Json }; Returns: Json };
      ds_partner_assign: { Args: { p_so: string }; Returns: Json };
      ds_partner_attach: { Args: { p_org: string; p_partner: string }; Returns: Json };
      ds_partner_invite: { Args: { p: Json }; Returns: Json };
      ds_partner_order_cancel: { Args: { p_id: string; p_reason: string }; Returns: Json };
      ds_partner_rule_save: { Args: { p: Json; p_partner: string }; Returns: Json };
      ds_partner_set_status: { Args: { p_id: string; p_status: string }; Returns: Json };
      ds_partners_page: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_plan_decide: {
        Args: { p_approve: boolean; p_change: string; p_note: string };
        Returns: Json;
      };
      ds_plan_live_products: { Args: { p_org: string }; Returns: number };
      ds_plan_propose: {
        Args: { p_code: string; p_reason: string; p_values: Json };
        Returns: Json;
      };
      ds_plan_state: { Args: { p_org: string }; Returns: Json };
      ds_price_approval_decide: { Args: { p_decision: string; p_id: string }; Returns: Json };
      ds_price_compute: {
        Args: {
          p_bands: Json;
          p_compare_at_bp: number;
          p_currency: string;
          p_fx: number;
          p_landed_usd_cents: number;
          p_min_profit_bp: number;
          p_rounding: string;
        };
        Returns: Json;
      };
      ds_pricing_get: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_pricing_save: { Args: { p_rules: Json }; Returns: Json };
      ds_product_visible: {
        Args: {
          p_org: string;
          p_product: Omit<
            Database["public"]["Tables"]["dropship_products"]["Row"],
            Database["public"]["Tables"]["dropship_products"]["ComputedFields"]
          >;
        };
        Returns: boolean;
      };
      ds_profit_bp: {
        Args: {
          p_currency: string;
          p_fx: number;
          p_landed_usd_cents: number;
          p_price_minor: number;
        };
        Returns: number;
      };
      ds_protection_release_due: { Args: Record<PropertyKey, never>; Returns: number };
      ds_public_brand: { Args: { p_token: string }; Returns: Json };
      ds_push_cancel: { Args: { p_job_ids: string[] }; Returns: Json };
      ds_push_claim: { Args: { p_limit?: number; p_worker: string }; Returns: Json[] };
      ds_push_complete: { Args: { p_job_id: string; p_result: Json }; Returns: Json };
      ds_push_enqueue: {
        Args: {
          p_confirm_below_min: string[];
          p_options: Json;
          p_product_ids: string[];
          p_request_key: string;
        };
        Returns: Json;
      };
      ds_push_fail: {
        Args: {
          p_code: string;
          p_job_id: string;
          p_message: string;
          p_permanent?: boolean;
          p_retry_after_s?: number;
        };
        Returns: Json;
      };
      ds_push_page: { Args: { p_product_ids?: string[] }; Returns: Json };
      ds_push_retry: {
        Args: { p_confirm_below_min?: string[]; p_job_ids: string[]; p_request_key: string };
        Returns: Json;
      };
      ds_pushed_list: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_rate_mapping_save: { Args: { p_mapping_id: string; p_method: string }; Returns: Json };
      ds_record_fx_rate: {
        Args: { p_currency: string; p_rate: number; p_source_name: string };
        Returns: Json;
      };
      ds_report_orders: {
        Args: { p_country: string; p_from: string; p_org: string; p_to: string };
        Returns: {
          buyer_currency: string;
          costs_cents: number;
          country: string;
          created_at: string;
          delivered_at: string;
          delivery_days: number;
          duties_cents: number;
          external_order_name: string;
          full_refund: boolean;
          fx_rate_to_usd: number;
          order_number: string;
          processing_cents: number;
          product_cents: number;
          profit_cents: number;
          refunded: boolean;
          refunds_cents: number;
          sales_usd_cents: number;
          shipped_at: string;
          shipping_cents: number;
          shipping_method: string;
          store_order_id: string;
        }[];
      };
      ds_reports_csv: { Args: { p_country: string; p_from: string; p_to: string }; Returns: Json };
      ds_reports_page: { Args: { p_country: string; p_from: string; p_to: string }; Returns: Json };
      ds_role_allows: { Args: { p_action: string; p_role: string }; Returns: boolean };
      ds_round_price: { Args: { p_exp: number; p_mode: string; p_raw: number }; Returns: number };
      ds_rules_for: { Args: { p_org: string }; Returns: Json };
      ds_settings_page: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_settings_save: { Args: { p: Json }; Returns: Json };
      ds_staff_approval_decide: {
        Args: { p_action: string; p_checks: Json; p_id: string; p_note: string };
        Returns: Json;
      };
      ds_staff_approval_get: { Args: { p_id: string }; Returns: Json };
      ds_staff_approvals_page: { Args: { p_tab: string }; Returns: Json };
      ds_staff_invoices: {
        Args: {
          p_from: string;
          p_limit: number;
          p_q: string;
          p_status: string;
          p_to: string;
          p_type: string;
        };
        Returns: Json;
      };
      ds_staff_rules_save: {
        Args: { p_price_auto_pct: number; p_ship_within_days: number };
        Returns: Json;
      };
      ds_staff_rules_save_v2: {
        Args: { p_price_auto_pct: number; p_price_cum_30d_pct: number; p_ship_within_days: number };
        Returns: Json;
      };
      ds_staff_suppliers_page: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_sup_bulk: {
        Args: { p_file_name: string; p_rows: Json; p_submit: boolean };
        Returns: Json;
      };
      ds_sup_home: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_sup_order: { Args: { p_id: string }; Returns: Json };
      ds_sup_order_problem: { Args: { p_id: string; p_note: string }; Returns: Json };
      ds_sup_order_ship: {
        Args: { p_carrier: string; p_carrier_name: string; p_id: string; p_tracking: string };
        Returns: Json;
      };
      ds_sup_orders: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_sup_price_change: { Args: { p_new_minor: number; p_price_id: string }; Returns: Json };
      ds_sup_products: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_sup_save_product: { Args: { p: Json; p_id: string; p_submit: boolean }; Returns: Json };
      ds_sup_slip: { Args: { p_id: string }; Returns: Json };
      ds_sup_stock_update: {
        Args: { p_qty: number; p_supplier_product_id: string };
        Returns: Json;
      };
      ds_sup_submission_get: { Args: { p_id: string }; Returns: Json };
      ds_supplier_application_checks: { Args: { p_id: string }; Returns: Json };
      ds_supplier_link_user: { Args: { p_supplier: string; p_user: string }; Returns: Json };
      ds_supported_currencies: { Args: Record<PropertyKey, never>; Returns: string[] };
      ds_team_invite: { Args: { p_email: string; p_role: string }; Returns: Json };
      ds_team_invite_accept: { Args: { p_id: string }; Returns: Json };
      ds_team_invite_cancel: { Args: { p_id: string }; Returns: Json };
      ds_team_invites_for_me: { Args: Record<PropertyKey, never>; Returns: Json };
      ds_team_remove: { Args: { p_user: string }; Returns: Json };
      ds_team_role: { Args: { p_org: string; p_uid: string }; Returns: string };
      ds_team_set_role: { Args: { p_role: string; p_user: string }; Returns: Json };
      ds_test_order_create: { Args: { p_order: Json; p_org: string }; Returns: Json };
      ds_text_check: { Args: { p_fields: Json; p_product_id: string }; Returns: Json };
      ds_text_problems: { Args: { p_fields: Json; p_product_id: string }; Returns: Json };
      ds_text_to_html: { Args: { p_text: string }; Returns: string };
      ds_unlink: { Args: { p_product_ids: string[]; p_request_key: string }; Returns: Json };
      ds_variant_landed: {
        Args: {
          p_country: string;
          p_extra_cents: number;
          p_method: string;
          p_mode: string;
          p_variant_id: string;
        };
        Returns: Json;
      };
      ds_variant_stock_label: { Args: { p_variant_id: string }; Returns: string };
      ds_wallet_get: { Args: Record<PropertyKey, never>; Returns: Json };
      ds10_approval_limit_cents: { Args: Record<PropertyKey, never>; Returns: number };
      ds10_case_carrier: { Args: { p_case: string; p_ref: string }; Returns: Json };
      ds10_case_for_staff: {
        Args: { p_case: string };
        Returns: {
          carrier_claim_ref: string | null;
          code: string;
          created_at: string;
          credit_document_id: string | null;
          decided_at: string | null;
          description: string;
          finance_approval_id: string | null;
          history: NonNullable<Json>;
          id: string;
          kind: string;
          merchant_choice: string | null;
          org_id: string;
          outcome: string | null;
          outcome_message: string | null;
          refund_cents: number | null;
          refund_destination: string | null;
          refund_journal_id: string | null;
          reship_store_order_id: string | null;
          return_reason: string | null;
          return_to: string | null;
          return_tracking: string | null;
          return_units: Json | null;
          status: string;
          store_order_id: string;
          suggested_refund_cents: number | null;
          ticket_id: string | null;
          updated_at: string;
          wh_return_id: string | null;
        };
        SetofOptions: {
          from: "*";
          to: "dropship_cases";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      ds10_case_json: {
        Args: {
          c: Omit<
            Database["public"]["Tables"]["dropship_cases"]["Row"],
            Database["public"]["Tables"]["dropship_cases"]["ComputedFields"]
          >;
          p_staff: boolean;
        };
        Returns: Json;
      };
      ds10_case_refund: {
        Args: { p_amount_cents: number; p_case: string; p_message?: string };
        Returns: Json;
      };
      ds10_case_reject: { Args: { p_case: string; p_message: string }; Returns: Json };
      ds10_case_reship: {
        Args: { p_case: string; p_lines?: Json; p_message?: string };
        Returns: Json;
      };
      ds10_case_step: {
        Args: { p_case: string; p_step: string; p_text: string };
        Returns: undefined;
      };
      ds10_claim_open: {
        Args: {
          p_choice: string;
          p_kind: string;
          p_message: string;
          p_photos?: string[];
          p_so: string;
        };
        Returns: Json;
      };
      ds10_claim_photo_can_read: { Args: { p_name: string }; Returns: boolean };
      ds10_claim_photo_can_upload: { Args: { p_name: string }; Returns: boolean };
      ds10_credit_note: {
        Args: {
          p_amount: number;
          p_destination: string;
          p_invoice: string;
          p_reason: string;
          p_ref: string;
          p_so: string;
        };
        Returns: string;
      };
      ds10_delivered_at: { Args: { p_so: string }; Returns: string };
      ds10_handed_over: { Args: { p_so: string }; Returns: boolean };
      ds10_is_dropship_return: { Args: { p_order: string; p_return: string }; Returns: boolean };
      ds10_label_created: { Args: { p_so: string }; Returns: boolean };
      ds10_notify: {
        Args: { p_body: string; p_link: string; p_org: string; p_title: string };
        Returns: undefined;
      };
      ds10_open_hold: {
        Args: { p_so: string };
        Returns: {
          amount_cents: number;
          auto_release_at: string | null;
          auto_release_days: number;
          checkout_id: string | null;
          created_at: string;
          created_by: string | null;
          currency: string;
          delivered_at: string | null;
          dispute_opened_at: string | null;
          dispute_opened_by: string | null;
          dispute_reason: string | null;
          dispute_resolution: string | null;
          dispute_resolved_at: string | null;
          dispute_resolved_by: string | null;
          division_id: string;
          document_id: string | null;
          funding_method: string;
          hold_journal_id: string | null;
          id: string;
          idempotency_key: string;
          invoice_id: string | null;
          legal_entity_id: string;
          milestone_label: string;
          milestones: NonNullable<Json>;
          order_id: string | null;
          org_id: string;
          pool_id: string | null;
          refunded_cents: number;
          release_rule: string;
          released_cents: number;
          service: string;
          status: string;
          store_order_id: string | null;
          target_id: string;
          target_type: string;
          updated_at: string;
        };
        SetofOptions: {
          from: "*";
          to: "escrow_holds";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      ds10_order_address: { Args: { p_address: Json; p_so: string }; Returns: Json };
      ds10_order_detail: { Args: { p_so: string }; Returns: Json };
      ds10_refund_approve: {
        Args: { p_approve: boolean; p_case: string; p_note?: string };
        Returns: Json;
      };
      ds10_refund_cap: { Args: { p_so: string }; Returns: number };
      ds10_refund_execute: { Args: { p_case: string }; Returns: Json };
      ds10_release_hold: { Args: { p_reason: string; p_so: string }; Returns: undefined };
      ds10_reship_create: { Args: { p_case: string; p_lines: Json }; Returns: string };
      ds10_return_open: {
        Args: { p_lines?: Json; p_message: string; p_reason: string; p_so: string; p_to: string };
        Returns: Json;
      };
      ds10_return_receive: { Args: { p_carrier_ref?: string; p_case: string }; Returns: Json };
      ds10_return_settle: {
        Args: { p_case: string; p_message?: string; p_refund_cents: number };
        Returns: Json;
      };
      ds10_return_suggest: { Args: { p_case: string }; Returns: number };
      ds10_reweigh_calc: { Args: { p_so: string }; Returns: Json };
      ds10_reweigh_decide: { Args: { p_decision: string; p_so: string }; Returns: Json };
      ds10_reweigh_dispute: { Args: { p_reason: string; p_reweigh: string }; Returns: Json };
      ds10_reweigh_dispute_decide: {
        Args: { p_answer: string; p_refund: boolean; p_reweigh: string };
        Returns: Json;
      };
      ds10_reweigh_photo_can_read: { Args: { p_name: string }; Returns: boolean };
      ds10_setting_int: {
        Args: { p_default: number; p_key: string; p_max: number; p_min: number };
        Returns: number;
      };
      ds10_staff_board: { Args: Record<PropertyKey, never>; Returns: Json };
      ds10_staff_edit: { Args: Record<PropertyKey, never>; Returns: boolean };
      ds10_staff_view: { Args: Record<PropertyKey, never>; Returns: boolean };
      ds10_support_page: { Args: Record<PropertyKey, never>; Returns: Json };
      ds10_ticket_context: { Args: { p_ticket: string }; Returns: Json };
      ds10_ticket_create: {
        Args: {
          p_attachments?: Json;
          p_body: string;
          p_category: string;
          p_order_ref: string;
          p_subject: string;
        };
        Returns: Json;
      };
      ds10_ticket_open: {
        Args: {
          p_attachments?: Json;
          p_body: string;
          p_category: string;
          p_org: string;
          p_so: string;
          p_subject: string;
        };
        Returns: string;
      };
      ds10_ticket_reply: {
        Args: { p_body: string; p_resolve: boolean; p_ticket: string };
        Returns: undefined;
      };
      ds12_brand_json: { Args: { p_for: string; p_org: string }; Returns: Json };
      ds12_claims_role: { Args: Record<PropertyKey, never>; Returns: string };
      ds12_health_can_view: { Args: Record<PropertyKey, never>; Returns: boolean };
      ds12_period_summary: {
        Args: { p_country: string; p_from: string; p_org: string; p_to: string };
        Returns: Json;
      };
      ds12_settings_org: { Args: { p_write: boolean }; Returns: string };
      ds12_text_problem: { Args: { p_text: string }; Returns: string };
      ds12_usd: { Args: { p_cents: number }; Returns: string };
      ds14_apply_price: { Args: { p_sub: string }; Returns: undefined };
      ds14_assert: { Args: { p_kind: string }; Returns: undefined };
      ds14_bool: { Args: { p: string }; Returns: boolean };
      ds14_bulk_group: { Args: { p_exclude: string; p_rows: Json }; Returns: Json };
      ds14_cents: { Args: { p: string }; Returns: number };
      ds14_create_draft: { Args: { p_sub: string; p_sup: string; pr: Json }; Returns: string };
      ds14_int: { Args: { p: string }; Returns: number };
      ds14_num: { Args: { p: string }; Returns: number };
      ds14_partner_accrue: { Args: Record<PropertyKey, never>; Returns: number };
      ds14_rules: { Args: Record<PropertyKey, never>; Returns: Json };
      ds14_sku_clash: { Args: { p_exclude: string; p_sku: string }; Returns: boolean };
      ds14_sku_clash_other: { Args: { p_sku: string; p_sub: string }; Returns: boolean };
      ds14_staff_can: { Args: { p_kind: string }; Returns: boolean };
      ds14_sup_order_row: {
        Args: {
          p_detail: boolean;
          p_po: Omit<
            Database["public"]["Tables"]["dropship_partner_orders"]["Row"],
            Database["public"]["Tables"]["dropship_partner_orders"]["ComputedFields"]
          >;
        };
        Returns: Json;
      };
      ds14_supplier: { Args: Record<PropertyKey, never>; Returns: string };
      ds14_validate_product: { Args: { p: Json; p_strict: boolean }; Returns: string[] };
      ds16_country_rule: { Args: { p_country: string }; Returns: Json };
      ds16_last_movement_at: { Args: { p_so: string }; Returns: string };
      ds16_markup_can: { Args: { p_kind: string }; Returns: boolean };
      ds16_markup_decide: {
        Args: { p_approve: boolean; p_id: string; p_note: string };
        Returns: Json;
      };
      ds16_markup_page: { Args: Record<PropertyKey, never>; Returns: Json };
      ds16_markup_pct_at: { Args: { p_at: string }; Returns: number };
      ds16_markup_propose: { Args: { p_pct: number; p_reason: string }; Returns: Json };
      ds16_markup_withdraw: { Args: { p_id: string }; Returns: Json };
      ds16_notify_ds_staff: {
        Args: { p_body: string; p_dedupe: string; p_link: string; p_title: string };
        Returns: undefined;
      };
      ds16_shipping_markup_pct: { Args: Record<PropertyKey, never>; Returns: number };
      ds16_supplier_bank_decide: {
        Args: { p_approve: boolean; p_id: string; p_note: string };
        Returns: Json;
      };
      ds16_supplier_bank_page: { Args: { p_supplier: string }; Returns: Json };
      ds16_supplier_bank_propose: {
        Args: { p: Json; p_reason: string; p_supplier: string };
        Returns: Json;
      };
      email_is_staff: { Args: { p_email: string }; Returns: boolean };
      emit_dropship_domain_event: {
        Args: {
          p_aggregate_id: string;
          p_aggregate_type: string;
          p_division_id?: string;
          p_event_type: string;
          p_idempotency_key: string;
          p_needs_external_push?: boolean;
          p_payload?: Json;
        };
        Returns: string;
      };
      emit_event: {
        Args: { p_agg_id: string; p_agg_type: string; p_payload?: Json; p_type: string };
        Returns: undefined;
      };
      escalate_session: {
        Args: {
          p_confidence?: number;
          p_excerpt?: string;
          p_reason: Database["public"]["Enums"]["escalation_reason"];
          p_session: string;
        };
        Returns: string;
      };
      escrow_account: { Args: { p_currency: string }; Returns: string };
      execute_escrow_action_internal: {
        Args: {
          p_action: string;
          p_actor: string;
          p_amount_cents: number;
          p_hold_id: string;
          p_reason: string;
          p_refund_destination?: string;
        };
        Returns: Json;
      };
      expire_holds: { Args: Record<PropertyKey, never>; Returns: number };
      expire_pool: { Args: { p_pool: string }; Returns: number };
      export_my_dropship_data: { Args: Record<PropertyKey, never>; Returns: Json };
      extend_pool_deadline: { Args: { p_deadline: string; p_pool: string }; Returns: undefined };
      fail_pool_and_refund_all: { Args: { p_pool_id: string; p_reason?: string }; Returns: Json };
      finance_act_on_escrow_hold: {
        Args: {
          p_action: string;
          p_amount_cents?: number;
          p_hold_id: string;
          p_reason?: string;
          p_refund_destination?: string;
        };
        Returns: Json;
      };
      force_settle_pool: { Args: { p_pool: string }; Returns: Json };
      fx_conversion_account: { Args: { p_currency: string }; Returns: string };
      generate_dropship_weekly_statement: {
        Args: { p_from?: string; p_org: string; p_to?: string };
        Returns: Json;
      };
      get_customer_credit_status: { Args: { p_division?: string; p_org: string }; Returns: Json };
      get_dropship_catalogue: {
        Args: { p_category?: string; p_country: string; p_page?: number; p_search?: string };
        Returns: {
          category: string;
          description: string;
          dimensions_cm: Json;
          fulfilment_type: string;
          has_battery: boolean;
          images: string[];
          min_order_qty: number;
          model_no: string;
          only_for_you: boolean;
          only_for_you_count: number;
          product_id: string;
          restricted_flags: Json;
          routes: Json;
          sourced_rfq_code: string;
          specs: Json;
          stock_status: string;
          title: string;
          total_count: number;
          variants: Json;
          weight_g: number;
        }[];
      };
      get_dropship_countries: {
        Args: Record<PropertyKey, never>;
        Returns: {
          country: string;
          has_active_routes: boolean;
          locked_by_staff: boolean;
        }[];
      };
      get_dropship_order_quote: {
        Args: {
          p_buyer_currency?: string;
          p_country: string;
          p_fx_rate_to_usd?: number;
          p_incoterm?: string;
          p_lines: Json;
          p_method: string;
          p_quote_mode?: string;
        };
        Returns: Json;
      };
      get_dropship_orders_report: {
        Args: { p_from?: string; p_org_id?: string; p_to?: string };
        Returns: {
          buyer_currency: string;
          channel: string;
          created_at: string;
          delivered_at: string;
          destination_country: string;
          duties_cents: number;
          escrow_auto_release_at: string;
          external_order_name: string;
          fx_rate_to_usd: number;
          incoterm: string;
          merchant_status: string;
          order_number: string;
          org_id: string;
          payment_state: string;
          processing_cents: number;
          product_cents: number;
          shipping_cents: number;
          shipping_method: string;
          store_order_id: string;
          total_cents: number;
        }[];
      };
      get_dropship_product: { Args: { p_country: string; p_product_id: string }; Returns: Json };
      get_dropship_publish_checklist: { Args: { p_product_id: string }; Returns: Json };
      get_dropship_quote: {
        Args: {
          p_country: string;
          p_incoterm?: string;
          p_method: string;
          p_qty?: number;
          p_variant_id: string;
        };
        Returns: Json;
      };
      get_dropship_variant_stock: {
        Args: { p_variant_id: string; p_warehouse_id?: string };
        Returns: Json;
      };
      get_my_dropship_access_state: { Args: Record<PropertyKey, never>; Returns: Json };
      get_my_dropship_onboarding_state: { Args: Record<PropertyKey, never>; Returns: Json };
      get_public_dropship_tracking: { Args: { p_token: string }; Returns: Json };
      get_shipment_carriers: {
        Args: { p_ids: string[] };
        Returns: {
          carrier_code: string;
          carrier_name: string;
          shipment_id: string;
        }[];
      };
      get_shipment_rates: {
        Args: { p_ids: string[] };
        Returns: {
          currency: string;
          rate_cents: number;
          shipment_id: string;
        }[];
      };
      get_status_labels: {
        Args: { p_domain: string };
        Returns: {
          merchant_label: string;
          merchant_status: string;
          source_status: string;
        }[];
      };
      get_store_order_escrow_info: { Args: { p_store_order_id: string }; Returns: Json };
      has_permission: {
        Args: { p_action: string; p_area: string; p_user: string };
        Returns: boolean;
      };
      has_role: { Args: { p_role: string }; Returns: boolean };
      held_payment_protection_by_division: {
        Args: { p_from?: string; p_include_test?: boolean; p_to?: string };
        Returns: {
          division_code: string;
          division_name: string;
          held_by_currency: Json;
          held_converted_minor: number;
          held_count: number;
        }[];
      };
      hold_account: { Args: { p_currency?: string; p_org: string }; Returns: string };
      hold_subject: {
        Args: { p_ref_id: string; p_ref_type: string; p_service: string };
        Returns: string;
      };
      hs_type_change_preview: {
        Args: { p_heading: string; p_type: string };
        Returns: {
          current_code: string;
          new_code: string;
          product_id: string;
          sku: string;
          status: string;
          title: string;
        }[];
      };
      import_dropship_from_sourcing: {
        Args: { p_rfq_id?: string; p_supplier_product_id: string };
        Returns: Json;
      };
      import_product_row: { Args: { p: Json }; Returns: string };
      in_division: { Args: { p_division: string; p_roles?: string[] }; Returns: boolean };
      is_admin: { Args: Record<PropertyKey, never>; Returns: boolean };
      is_company_wide_finance_or_admin: { Args: Record<PropertyKey, never>; Returns: boolean };
      is_my_customer: { Args: { p_org: string }; Returns: boolean };
      is_my_supplier: { Args: { p_supplier: string }; Returns: boolean };
      is_staff: { Args: Record<PropertyKey, never>; Returns: boolean };
      is_uae_vat_entity: { Args: { p_entity: string }; Returns: boolean };
      issue_order_qc_report: {
        Args: { p_document_id?: string; p_order: string; p_window_days?: number };
        Returns: Json;
      };
      issue_pay_later_shipment_invoice: { Args: { p_order: string }; Returns: string };
      issue_payment_refund: {
        Args: {
          p_amount_cents: number;
          p_destination?: string;
          p_idempotency_key?: string;
          p_invoice_id: string;
          p_org: string;
          p_reason: string;
        };
        Returns: Json;
      };
      issue_proforma_tax_invoice: {
        Args: { p_amount: number; p_kind: string; p_proforma: string };
        Returns: string;
      };
      issue_service_proforma: {
        Args: {
          p_currency?: string;
          p_lines: Json;
          p_org: string;
          p_ref: string;
          p_ref_type: string;
          p_service: string;
          p_title: string;
        };
        Returns: string;
      };
      job_apply_currency_switches: { Args: Record<PropertyKey, never>; Returns: number };
      job_carrier_tracking_poll: { Args: Record<PropertyKey, never>; Returns: number };
      job_certificate_expiry: { Args: Record<PropertyKey, never>; Returns: undefined };
      job_cleanup: { Args: Record<PropertyKey, never>; Returns: undefined };
      job_close_claim_windows: { Args: Record<PropertyKey, never>; Returns: number };
      job_connector_sync: { Args: Record<PropertyKey, never>; Returns: number };
      job_dispatch_outbox: { Args: Record<PropertyKey, never>; Returns: number };
      job_expire_quotes: { Args: Record<PropertyKey, never>; Returns: number };
      job_fx_ecb: { Args: Record<PropertyKey, never>; Returns: number };
      job_order_inspection_windows: { Args: Record<PropertyKey, never>; Returns: Json };
      job_pools: { Args: Record<PropertyKey, never>; Returns: Json };
      job_publish_scheduled_terms: { Args: Record<PropertyKey, never>; Returns: undefined };
      job_reset_ad_budgets: { Args: Record<PropertyKey, never>; Returns: undefined };
      join_pool: {
        Args: {
          p_address?: string;
          p_max_unit_price_minor?: number;
          p_pay_source?: string;
          p_pool: string;
          p_qty: number;
          p_rollover_next?: boolean;
          p_terms?: string;
          p_variant?: string;
        };
        Returns: string;
      };
      journal_may_be_company_wide: {
        Args: {
          r: Omit<
            Database["public"]["Tables"]["journals"]["Row"],
            Database["public"]["Tables"]["journals"]["ComputedFields"]
          >;
        };
        Returns: boolean;
      };
      ledger_account: {
        Args: {
          p_code: string;
          p_currency?: string;
          p_kind: string;
          p_name: string;
          p_org?: string;
        };
        Returns: string;
      };
      list_customs_policy: {
        Args: Record<PropertyKey, never>;
        Returns: {
          approved_by: string;
          approved_by_name: string;
          block_below_pct: number;
          created_at: string;
          effective_from: string;
          id: string;
          note: string;
          proposed_by: string;
          proposed_by_name: string;
          reject_reason: string;
          shipping_in_declared_value: string;
          status: string;
          superseded_at: string;
          version: number;
        }[];
      };
      list_dropship_merchants_staff: { Args: Record<PropertyKey, never>; Returns: Json };
      list_dropship_product_requests: {
        Args: { p_status?: string };
        Returns: {
          category_label: string;
          created_at: string;
          created_dropship_product_id: string;
          details: string;
          merchant_label: string;
          monthly_volume_band: string;
          org_kyc_status: string;
          org_name: string;
          product_link: string;
          quoted_country: string;
          quoted_landed_cents: number;
          rfq_code: string;
          rfq_id: string;
          rfq_status: string;
          ship_to_countries: string[];
          target_landed_cents: number;
          title: string;
          updated_at: string;
          wants_brand: boolean;
        }[];
      };
      list_duty_rate_versions: {
        Args: Record<PropertyKey, never>;
        Returns: {
          activated_by: string;
          activated_by_name: string;
          confirmed: number;
          created_at: string;
          created_by: string;
          created_by_name: string;
          effective_from: string;
          entries: number;
          id: string;
          note: string;
          status: string;
          submitted_at: string;
          submitted_by: string;
          submitted_by_name: string;
          superseded_at: string;
          version: number;
        }[];
      };
      list_fee_versions: {
        Args: Record<PropertyKey, never>;
        Returns: {
          approved_by: string;
          approved_by_name: string;
          branded_packaging_cents: number;
          created_at: string;
          dispute_window_days: number;
          effective_from: string;
          id: string;
          insurance_bp: number;
          note: string;
          packaging_cents: number;
          pick_pack_extra_cents: number;
          pick_pack_first_cents: number;
          proposed_by: string;
          proposed_by_name: string;
          return_handling_cents: number;
          status: string;
          storage_per_cbm_day_cents: number;
          superseded_at: string;
          version: number;
          weigh_tolerance_g: number;
          weigh_tolerance_pct: number;
        }[];
      };
      list_my_dropship_requests: {
        Args: Record<PropertyKey, never>;
        Returns: {
          category_label: string;
          created_at: string;
          dropship_model_no: string;
          dropship_product_id: string;
          dropship_product_status: string;
          fee_cents: number;
          merchant_label: string;
          merchant_status: string;
          monthly_volume_band: string;
          quoted_country: string;
          quoted_landed_cents: number;
          rfq_code: string;
          rfq_id: string;
          ship_to_countries: string[];
          target_landed_cents: number;
          title: string;
          wants_brand: boolean;
        }[];
      };
      list_my_dropship_sample_orders: {
        Args: { p_product_id?: string };
        Returns: {
          created_at: string;
          delivered_at: string;
          destination_country: string;
          duties_cents: number;
          incoterm: string;
          merchant_status: string;
          model_no: string;
          order_number: string;
          processing_cents: number;
          product_cents: number;
          product_id: string;
          qty: number;
          shipping_cents: number;
          shipping_method: string;
          store_order_id: string;
          title_snapshot: string;
          total_cents: number;
          tracking_no: string;
          variant_id: string;
          variant_label: string;
        }[];
      };
      list_rate_card_imports: {
        Args: Record<PropertyKey, never>;
        Returns: {
          counts: Json;
          created_at: string;
          decided_at: string;
          decided_by: string;
          decided_by_name: string;
          effective_from: string;
          errors: Json;
          file_name: string;
          id: string;
          note: string;
          proposed_by: string;
          proposed_by_name: string;
          published: Json;
          reject_reason: string;
          replace_keys: string[];
          rows: Json;
          source: string;
          status: string;
          submitted_at: string;
        }[];
      };
      list_shipping_rate_cards: {
        Args: { p_include_inactive?: boolean };
        Returns: {
          active: boolean;
          allows_battery: boolean;
          allows_liquid: boolean;
          allows_magnet: boolean;
          allows_powder: boolean;
          approved_by_name: string;
          base_cents: number;
          carrier_code: string;
          carrier_name: string;
          carrier_service_code: string;
          country: string;
          created_at: string;
          created_by_name: string;
          days_max: number;
          days_min: number;
          effective_from: string;
          fuel_surcharge_bp: number;
          id: string;
          import_id: string;
          max_weight_g: number;
          method: string;
          per_100g_cents: number;
          proposed_by_name: string;
          remote_area_fee_cents: number;
          service_label: string;
          step_g: number;
          used_count: number;
          version: number;
          volumetric_divisor: number;
        }[];
      };
      list_sourcing_candidates_for_dropship: {
        Args: { p_limit?: number };
        Returns: {
          existing_dropship_model_no: string;
          existing_dropship_product_id: string;
          for_org_id: string;
          for_org_name: string;
          rfq_code: string;
          rfq_id: string;
          sourcing_item_id: string;
          sourcing_product_id: string;
          sourcing_sku: string;
          sourcing_title: string;
          supplier_code: string;
          supplier_id: string;
          supplier_name: string;
          supplier_product_id: string;
          supplier_verified: boolean;
          unit_cost_cents: number;
        }[];
      };
      list_sourcing_supplier_products: {
        Args: { p_limit?: number };
        Returns: {
          sourcing_product_id: string;
          sourcing_sku: string;
          sourcing_title: string;
          supplier_code: string;
          supplier_id: string;
          supplier_model: string;
          supplier_name: string;
          supplier_product_id: string;
          unit_cost_cents: number;
        }[];
      };
      log_assistant_open: { Args: { p_session: string }; Returns: undefined };
      log_banner_event: {
        Args: { p_banner: string; p_event: string; p_region: string; p_slot: string };
        Returns: undefined;
      };
      log_catalog_change: {
        Args: { p_action: string; p_details?: Json; p_entity_id: string };
        Returns: undefined;
      };
      log_staff_view: {
        Args: { p_details?: Json; p_entity: string; p_entity_id: string };
        Returns: undefined;
      };
      log_status: {
        Args: { p_entity: string; p_from: string; p_id: string; p_reason?: string; p_to: string };
        Returns: undefined;
      };
      lookup_duty_rate: { Args: { p_country: string; p_hs_code?: string }; Returns: Json };
      maintenance_enabled: { Args: Record<PropertyKey, never>; Returns: boolean };
      mark_quotes_viewed: { Args: { p_rfq: string }; Returns: number };
      mark_store_order_paid: {
        Args: { p_escrow_hold_id?: string; p_store_order_id: string; p_wallet_hold_id?: string };
        Returns: Json;
      };
      merge_category: { Args: { p_from: string; p_to: string }; Returns: number };
      merge_duplicate_org: { Args: { p_drop: string; p_keep: string }; Returns: Json };
      mfa_fresh: { Args: { p_minutes?: number }; Returns: boolean };
      mfa_recent: { Args: Record<PropertyKey, never>; Returns: boolean };
      min_price_platform: {
        Args: {
          p: Omit<
            Database["public"]["Tables"]["products"]["Row"],
            Database["public"]["Tables"]["products"]["ComputedFields"]
          >;
        };
        Returns: number;
      };
      moderation_tab_counts: { Args: { p_division?: string; p_supplier?: string }; Returns: Json };
      money_modules: { Args: Record<PropertyKey, never>; Returns: string[] };
      my_account_team: { Args: Record<PropertyKey, never>; Returns: Json };
      my_active_sessions: { Args: Record<PropertyKey, never>; Returns: number };
      my_notifications: {
        Args: Record<PropertyKey, never>;
        Returns: {
          body: string;
          created_at: string;
          division_id: string;
          id: string;
          link: string;
          org_id: string;
          read_at: string;
          service: string;
          title: string;
          user_id: string;
        }[];
      };
      my_org_id: { Args: Record<PropertyKey, never>; Returns: string };
      my_org_ids: { Args: Record<PropertyKey, never>; Returns: string[] };
      my_wallet_balance: { Args: { p_currency?: string }; Returns: number };
      my_wallet_credit: {
        Args: { p_currency?: string };
        Returns: {
          available_minor: number;
          balance_minor: number;
          credit_limit_minor: number;
          currency: string;
        }[];
      };
      my_wallet_summary: { Args: Record<PropertyKey, never>; Returns: Json };
      next_document_number: {
        Args: { p_at?: string; p_division?: string; p_entity?: string; p_kind: string };
        Returns: string;
      };
      next_dropship_import_job_code: { Args: Record<PropertyKey, never>; Returns: string };
      next_ds_product_model_no: { Args: Record<PropertyKey, never>; Returns: string };
      next_product_external_id: { Args: { p_supplier: string }; Returns: string };
      next_store_order_number: { Args: Record<PropertyKey, never>; Returns: string };
      office_approval_queue: {
        Args: { p_limit?: number; p_status?: string };
        Returns: {
          amount_minor: number;
          can_decide: boolean;
          code: string;
          currency: string;
          decide_rpc: string;
          decided_at: string;
          decided_by: string;
          decided_by_name: string;
          id: string;
          kind: string;
          org_id: string;
          org_name: string;
          reason: string;
          ref_id: string;
          ref_type: string;
          requested_at: string;
          requested_by: string;
          requested_by_name: string;
          source: string;
          status: string;
        }[];
      };
      office_finance_role: { Args: Record<PropertyKey, never>; Returns: string };
      office_guard: { Args: Record<PropertyKey, never>; Returns: string };
      office_json_text: {
        Args: { p: Json; p_max: number; p_min: number; p_what: string };
        Returns: string;
      };
      office_money_text: { Args: { p_currency: string; p_minor: number }; Returns: string };
      open_escrow_dispute: { Args: { p_hold_id: string; p_reason: string }; Returns: Json };
      open_pool: {
        Args: {
          p_address?: string;
          p_deadline?: string;
          p_max_unit_price_minor?: number;
          p_min_pledge?: number;
          p_pay_source?: string;
          p_product: string;
          p_qty?: number;
          p_rollover_next?: boolean;
          p_target_qty?: number;
          p_variant?: string;
        };
        Returns: string;
      };
      order_balance_cleared: {
        Args: {
          p_order: Omit<
            Database["public"]["Tables"]["orders"]["Row"],
            Database["public"]["Tables"]["orders"]["ComputedFields"]
          >;
        };
        Returns: boolean;
      };
      order_incoterm_code: { Args: { p_incoterm: string }; Returns: string };
      order_setting_days: { Args: { p_default: number; p_key: string }; Returns: number };
      order_transition_allowed: {
        Args: {
          p_from: Database["public"]["Enums"]["order_status"];
          p_to: Database["public"]["Enums"]["order_status"];
        };
        Returns: boolean;
      };
      parse_unambiguous_box_cm: {
        Args: { p_raw: string };
        Returns: {
          h_cm: number;
          l_cm: number;
          w_cm: number;
        }[];
      };
      parse_unambiguous_weight_g: { Args: { p_raw: string }; Returns: number };
      pay_service_proforma: {
        Args: {
          p_amount: number;
          p_document: string;
          p_idempotency_key?: string;
          p_method: string;
          p_reference?: string;
        };
        Returns: Json;
      };
      pay_with_protection_wallet: {
        Args: {
          p_amount_cents: number;
          p_currency?: string;
          p_idempotency_key?: string;
          p_service: string;
          p_target_id: string;
          p_target_type: string;
        };
        Returns: Json;
      };
      payment_division_for_service: {
        Args: { p_fallback?: string; p_service: string };
        Returns: string;
      };
      payment_supports_currency: { Args: { p_currency: string }; Returns: boolean };
      place_hold: {
        Args: {
          p_amount_cents: number;
          p_expires_at?: string;
          p_org: string;
          p_ref_id: string;
          p_ref_type: string;
          p_service: string;
        };
        Returns: string;
      };
      pool_check_confirmed: { Args: { p_pool: string }; Returns: undefined };
      pool_log: {
        Args: { p_body?: string; p_kind: string; p_pool: string; p_qty?: number; p_title: string };
        Returns: undefined;
      };
      pool_refund_deposit: {
        Args: {
          p_idem: string;
          p_memo: string;
          pl: Omit<
            Database["public"]["Tables"]["pool_pledges"]["Row"],
            Database["public"]["Tables"]["pool_pledges"]["ComputedFields"]
          >;
        };
        Returns: undefined;
      };
      pool_setting_int: { Args: { p_default: number; p_key: string }; Returns: number };
      pool_unit_price: {
        Args: { p_currency: string; p_fx: string; p_product: string; p_qty: number };
        Returns: number;
      };
      portal_products: {
        Args: Record<PropertyKey, never>;
        Returns: {
          archived_at: string | null;
          archived_by_supplier_from: Database["public"]["Enums"]["product_status"] | null;
          carton_size_mm: string | null;
          category_id: string | null;
          colour_box_mm: string | null;
          created_at: string;
          created_by: string | null;
          currency: string;
          description: string | null;
          division_id: string;
          external_id: string;
          factory_model: string | null;
          featured: boolean;
          gross_weight: string | null;
          hs_classify_pending: boolean;
          hs_code: string | null;
          hs_code_confidence: number | null;
          hs_code_note: string | null;
          hs_code_source: string | null;
          hs_code_status: string;
          hs_product_type_id: string | null;
          id: string;
          image_url: string | null;
          import_notes: string | null;
          incoterm: string | null;
          is_seed: boolean;
          item_id: string;
          lead_time_days: number | null;
          listing_status: string;
          markup_pct: number | null;
          min_price_cents: number | null;
          moderation_hold: boolean;
          moderation_hold_reason: string | null;
          moq: number;
          net_weight: string | null;
          octopus_dropship: boolean;
          origin_country: string | null;
          pool_minimum_pledge: number | null;
          product_size_mm: string | null;
          qty_per_carton: string | null;
          ready_to_ship: boolean;
          rejection_reason: string | null;
          search: unknown;
          sell_price_mode: string;
          selling_points_raw: string | null;
          seo_description: string | null;
          seo_title: string | null;
          size_notes: string | null;
          sku: string | null;
          sku_norm: string | null;
          slug: string;
          specification_raw: string | null;
          status: Database["public"]["Enums"]["product_status"];
          supplier_id: string;
          title: string;
          unit: string;
          updated_at: string;
        }[];
        SetofOptions: {
          from: "*";
          to: "products";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      post_customer_message: {
        Args: { p_content: string; p_page?: string; p_session: string };
        Returns: string;
      };
      post_document_receivable: { Args: { p_doc: string }; Returns: string };
      post_journal: {
        Args: {
          p_entries: Json;
          p_idem?: string;
          p_memo: string;
          p_ref_id?: string;
          p_ref_type?: string;
          p_stream?: string;
        };
        Returns: string;
      };
      post_request_message: {
        Args: { p_body: string; p_id: string; p_kind: string };
        Returns: string;
      };
      preview_shipping_rate_card_import: {
        Args: { p_rows: Json };
        Returns: {
          action: string;
          changes: Json;
          current_version: number;
          normalized: Json;
          rate_key: string;
          reason: string;
          replaces_ids: string[];
          row_no: number;
        }[];
      };
      process_dropship_domain_events: { Args: { p_limit?: number }; Returns: Json };
      product_editable: { Args: { p: string }; Returns: boolean };
      product_is_my_supplier: { Args: { p_product: string }; Returns: boolean };
      product_publish_blocker: { Args: { p_product: string }; Returns: string };
      product_submit_blocker: { Args: { p_product: string }; Returns: string };
      product_visible: { Args: { p: string }; Returns: boolean };
      propose_customer_credit_terms: {
        Args: {
          p_credit_limit_cents: number;
          p_currency?: string;
          p_division?: string;
          p_net_days?: number;
          p_note?: string;
          p_org: string;
        };
        Returns: string;
      };
      propose_customs_policy: {
        Args: { p_block_below_pct: number; p_note?: string; p_shipping_rule: string };
        Returns: string;
      };
      propose_fee_version: {
        Args: {
          p_branded_packaging_cents?: number;
          p_dispute_window_days?: number;
          p_note?: string;
          p_packaging_cents?: number;
          p_pick_pack_extra_cents: number;
          p_pick_pack_first_cents: number;
          p_return_handling_cents?: number;
          p_storage_per_cbm_day_cents?: number;
          p_weigh_tolerance_g?: number;
          p_weigh_tolerance_pct?: number;
        };
        Returns: string;
      };
      protection_hold_account: { Args: { p_currency?: string; p_org: string }; Returns: string };
      public_dropship_processing_fee: { Args: Record<PropertyKey, never>; Returns: Json };
      publish_dropship_product: { Args: { p_product_id: string }; Returns: Json };
      publish_shipping_rate_card: {
        Args: {
          p_allows_battery?: boolean;
          p_allows_liquid?: boolean;
          p_allows_magnet?: boolean;
          p_allows_powder?: boolean;
          p_base_cents: number;
          p_carrier_code: string;
          p_carrier_service_code: string;
          p_country: string;
          p_days_max: number;
          p_days_min: number;
          p_fuel_surcharge_bp?: number;
          p_import_id?: string;
          p_max_weight_g?: number;
          p_method: string;
          p_per_100g_cents: number;
          p_remote_area_fee_cents?: number;
          p_service_label?: string;
          p_step_g?: number;
          p_volumetric_divisor?: number;
        };
        Returns: string;
      };
      publish_terms: { Args: { p_id: string; p_publish_at?: string }; Returns: string };
      quote_carrier_rates: {
        Args: { p_carrier_code: string; p_country: string; p_parcels?: number; p_weight_g: number };
        Returns: {
          carrier_code: string;
          carrier_service_code: string;
          days_max: number;
          days_min: number;
          method: string;
          price_cents: number;
          rate_card_id: string;
          service_label: string;
          version: number;
        }[];
      };
      quote_list_add: {
        Args: { p_notes?: string; p_product: string; p_quantity?: number };
        Returns: Json;
      };
      quote_list_remove: { Args: { p_item: string }; Returns: Json };
      quote_list_submit: {
        Args: {
          p_destination_city?: string;
          p_destination_country: string;
          p_idem?: string;
          p_notes?: string;
        };
        Returns: Json;
      };
      quote_list_update: {
        Args: { p_item: string; p_notes?: string; p_quantity: number };
        Returns: Json;
      };
      quote_list_update_details: {
        Args: {
          p_customisation?: string;
          p_item: string;
          p_quantity: number;
          p_target_price_minor?: number;
        };
        Returns: Json;
      };
      raise_order_inspection_defect: {
        Args: { p_order: string; p_summary: string };
        Returns: Json;
      };
      rate_card_can_edit: { Args: Record<PropertyKey, never>; Returns: boolean };
      reassign_account_manager: {
        Args: { p_org: string; p_reason: string; p_staff: string };
        Returns: undefined;
      };
      receivable_account: { Args: { p_currency?: string; p_org: string }; Returns: string };
      receive_sourcing_handoff_at_3pl: {
        Args: { p_handoff_id: string; p_warehouse_id?: string };
        Returns: Json;
      };
      recompute_sell_prices: { Args: { p_product: string }; Returns: number };
      record_ad_click: { Args: { p_campaign: string; p_fingerprint: string }; Returns: boolean };
      record_bot_reply: {
        Args: {
          p_confidence: number;
          p_content: string;
          p_latency_ms?: number;
          p_session: string;
          p_tokens?: number;
          p_tools?: Json;
        };
        Returns: Json;
      };
      record_integration_test: {
        Args: { p_code: string; p_ok: boolean; p_summary: string };
        Returns: undefined;
      };
      record_payment: {
        Args: {
          p_amount: number;
          p_method: string;
          p_order: string;
          p_provider_event?: string;
          p_reference: string;
        };
        Returns: string;
      };
      record_warehouse_stock_movement: {
        Args: {
          p_item_id: string;
          p_kind: string;
          p_qty: number;
          p_reason: string;
          p_store_order_id?: string;
          p_warehouse_id?: string;
        };
        Returns: Json;
      };
      recovery_compare: {
        Args: { p_ids?: string[]; p_limit?: number; p_table: string };
        Returns: Json;
      };
      recovery_tables: {
        Args: Record<PropertyKey, never>;
        Returns: {
          restorable: boolean;
          row_count: number;
          table_name: string;
        }[];
      };
      ref_label: { Args: { p: string }; Returns: string };
      refund_capture: {
        Args: { p_amount_cents: number; p_hold: string; p_idem: string; p_reason: string };
        Returns: undefined;
      };
      refunds_account: { Args: { p_currency?: string }; Returns: string };
      reject_bank_transfer: { Args: { p_reason: string; p_topup: string }; Returns: undefined };
      reject_customs_policy: { Args: { p_id: string; p_reason: string }; Returns: Json };
      reject_duty_rate_version: { Args: { p_reason: string; p_version_id: string }; Returns: Json };
      reject_fee_version: { Args: { p_fee_version_id: string; p_reason: string }; Returns: Json };
      reject_quote: { Args: { p_quote: string; p_reason?: string }; Returns: Json };
      reject_rate_card_import: { Args: { p_id: string; p_reason: string }; Returns: Json };
      release_hold: {
        Args: { p_expired?: boolean; p_hold: string; p_reason?: string };
        Returns: undefined;
      };
      release_moderation_hold: { Args: { p_note?: string; p_product: string }; Returns: string };
      release_shipment_bl: {
        Args: {
          p_bl_number?: string;
          p_reason?: string;
          p_release_state?: string;
          p_shipment: string;
        };
        Returns: Json;
      };
      reply_ticket: {
        Args: {
          p_body: string;
          p_internal?: boolean;
          p_status?: Database["public"]["Enums"]["ticket_status"];
          p_ticket: string;
        };
        Returns: undefined;
      };
      request_approval: {
        Args: {
          p_amount_cents: number;
          p_margin_pct?: number;
          p_org: string;
          p_reason?: string;
          p_ref_id: string;
          p_ref_type: string;
          p_service: string;
        };
        Returns: Json;
      };
      request_backup: { Args: { p_note?: string }; Returns: string };
      request_currency_switch: {
        Args: {
          p_effective_at?: string;
          p_note?: string;
          p_rate: number;
          p_to: string;
          p_wallet_option?: string;
        };
        Returns: string;
      };
      request_dropship_access: {
        Args: {
          p_countries?: string[];
          p_expected_orders_band?: string;
          p_store_address?: string;
          p_store_platform?: string;
        };
        Returns: Json;
      };
      request_export: {
        Args: {
          p_email?: boolean;
          p_format: string;
          p_from?: string;
          p_modules: string[];
          p_title?: string;
          p_to?: string;
        };
        Returns: string;
      };
      request_finance_approval: {
        Args: {
          p_amount: number;
          p_kind: string;
          p_order?: string;
          p_org?: string;
          p_reason: string;
          p_supplier?: string;
        };
        Returns: string;
      };
      request_restore: {
        Args: {
          p_backup: string;
          p_modules?: string[];
          p_reason: string;
          p_records?: Json;
          p_type: string;
        };
        Returns: string;
      };
      request_service: {
        Args: { p_details: Json; p_idem?: string; p_product?: string; p_service: string };
        Returns: string;
      };
      request_topup: {
        Args: { p_amount: number; p_method: string; p_reference: string };
        Returns: string;
      };
      request_visible: { Args: { p_id: string; p_kind: string }; Returns: boolean };
      require_step_up: { Args: Record<PropertyKey, never>; Returns: undefined };
      resolve_dropship_status_mapping: {
        Args: { p_source_domain: string; p_source_status: string };
        Returns: Json;
      };
      resolve_escalation: {
        Args: { p_close_session?: boolean; p_outcome: string; p_session: string };
        Returns: undefined;
      };
      resolve_order_inspection_defect: {
        Args: { p_action?: string; p_order: string; p_resolution: string };
        Returns: Json;
      };
      resolve_product_slug_redirect: { Args: { p_old_slug: string }; Returns: string };
      respond_dropship_request_quote: {
        Args: { p_action: string; p_rfq_id: string };
        Returns: Json;
      };
      restorable_tables: { Args: Record<PropertyKey, never>; Returns: string[] };
      restore_records: {
        Args: { p_ids: string[]; p_reason: string; p_table: string };
        Returns: number;
      };
      restore_report: {
        Args: {
          p_checks?: Json;
          p_error?: string;
          p_github_run_id?: string;
          p_id: string;
          p_phase?: string;
          p_report?: Json;
          p_status: Database["public"]["Enums"]["restore_status"];
        };
        Returns: undefined;
      };
      restore_supplier: { Args: { p_supplier: string }; Returns: Json };
      retry_outbox: { Args: { p_id: string }; Returns: undefined };
      revenue_account: { Args: { p_currency?: string; p_stream: string }; Returns: string };
      review_dropship_merchant_profile: {
        Args: { p_internal_note?: string; p_org_id: string; p_reason: string; p_status: string };
        Returns: Json;
      };
      review_dropship_profile: {
        Args: { p_note?: string; p_org: string; p_status: string };
        Returns: undefined;
      };
      review_kyc: {
        Args: {
          p_customer_message?: string;
          p_note?: string;
          p_submission: string;
          p_to: Database["public"]["Enums"]["kyc_status"];
        };
        Returns: undefined;
      };
      review_supplier_application: {
        Args: { p_id: string; p_note?: string; p_status: string };
        Returns: undefined;
      };
      rfq_has_my_supplier_quote: { Args: { p_rfq: string }; Returns: boolean };
      rfq_in_my_org: { Args: { p_rfq: string }; Returns: boolean };
      round_minor: { Args: { p_amount: number; p_currency: string }; Returns: number };
      run_credit_and_saas_overdue_check: { Args: Record<PropertyKey, never>; Returns: Json };
      run_payment_reconciliation: { Args: Record<PropertyKey, never>; Returns: Json };
      run_weekly_dropship_statements: { Args: Record<PropertyKey, never>; Returns: Json };
      saas_billing_page: { Args: Record<PropertyKey, never>; Returns: Json };
      saas_finance_can: { Args: Record<PropertyKey, never>; Returns: boolean };
      saas_override_remove: { Args: { p_org: string; p_reason: string }; Returns: Json };
      saas_override_set: {
        Args: { p_extra_days: number; p_kind: string; p_org: string; p_reason: string };
        Returns: Json;
      };
      saas_switch_decide: { Args: { p_approve: boolean; p_note: string }; Returns: Json };
      saas_switch_propose: {
        Args: { p_enable: boolean; p_reason: string; p_start_at: string };
        Returns: Json;
      };
      saas_switch_withdraw: { Args: Record<PropertyKey, never>; Returns: Json };
      save_company_bank_account: { Args: { p: Json }; Returns: string };
      save_company_interests: { Args: { p_services: string[] }; Returns: string[] };
      save_my_dropship_seller_profile: {
        Args: {
          p_brand_name: string;
          p_return_city?: string;
          p_return_country?: string;
          p_return_line1: string;
          p_return_line2?: string;
          p_return_name: string;
          p_return_postal_code?: string;
          p_return_region?: string;
        };
        Returns: Json;
      };
      save_order_qc_report: {
        Args: {
          p_file_name?: string;
          p_file_path?: string;
          p_issue_now?: boolean;
          p_mime_type?: string;
          p_order: string;
          p_result?: string;
          p_size_bytes?: number;
          p_summary: string;
          p_window_days?: number;
        };
        Returns: Json;
      };
      save_rate_card_import: {
        Args: {
          p_column_map: Json;
          p_errors: Json;
          p_file_name: string;
          p_id: string;
          p_note: string;
          p_replace_keys: string[];
          p_rows: Json;
          p_rows_in_file: number;
          p_source: string;
          p_submit: boolean;
        };
        Returns: Json;
      };
      save_ui_prefs: { Args: { p_patch: Json }; Returns: Json };
      save_view: {
        Args: {
          p_columns?: Json;
          p_filters?: Json;
          p_id: string;
          p_is_default?: boolean;
          p_name: string;
          p_page: string;
          p_scope?: string;
          p_shared_role?: string;
          p_sort?: Json;
        };
        Returns: string;
      };
      save_workspace_tabs: { Args: { p_active?: string; p_tabs: Json }; Returns: string };
      scrub_dropship_whitelabel_text: { Args: { p_text: string }; Returns: Json };
      send_quote: {
        Args: {
          p_incoterm: string;
          p_lead_days: number;
          p_moq?: number;
          p_notes?: string;
          p_quantity: number;
          p_rfq: string;
          p_sample_price_cents?: number;
          p_shipping_cents?: number;
          p_supplier: string;
          p_unit_price_cents: number;
        };
        Returns: string;
      };
      service_price_info: {
        Args: { p_code: string; p_currency?: string };
        Returns: {
          amount_minor: number;
          converted: boolean;
          currency: string;
        }[];
      };
      set_assistant_opt_out: { Args: { p_opt_out: boolean }; Returns: undefined };
      set_brand_project_status: {
        Args: { p_id: string; p_reason?: string; p_to: string };
        Returns: Json;
      };
      set_company_service: {
        Args: { p_org: string; p_plan?: string; p_service: string; p_status: string };
        Returns: undefined;
      };
      set_customer_limits: {
        Args: {
          p_max_month_cents: number;
          p_max_order_cents: number;
          p_min_margin_pct: number;
          p_org: string;
        };
        Returns: undefined;
      };
      set_dropship_features: { Args: { p_features: Json }; Returns: Json };
      set_dropship_markets: {
        Args: { p_countries: string[]; p_lock?: boolean; p_org_id?: string };
        Returns: Json;
      };
      set_dropship_merchant_status: {
        Args: { p_org_id: string; p_reason: string; p_status: string };
        Returns: Json;
      };
      set_dropship_request_landed_quote: {
        Args: { p_country?: string; p_landed_cents: number; p_rfq_id: string };
        Returns: Json;
      };
      set_fx_rate: {
        Args: { p_effective_from?: string; p_note?: string; p_rate: number };
        Returns: string;
      };
      set_maintenance: {
        Args: { p_enabled: boolean; p_message?: string; p_retry_after?: number };
        Returns: undefined;
      };
      set_manager_limits: {
        Args: { p_manager: string; p_max_amount_cents: number; p_min_margin_pct: number };
        Returns: undefined;
      };
      set_org_credit_eligible: {
        Args: { p_org: string; p_reason: string; p_value: boolean };
        Returns: Json;
      };
      set_out_of_office: { Args: { p_value: boolean }; Returns: undefined };
      set_product_item_hs: {
        Args: { p_hs_code?: string; p_origin_country?: string; p_product_id: string };
        Returns: undefined;
      };
      set_product_pricing: {
        Args: { p_markup?: number; p_mode: string; p_product: string };
        Returns: number;
      };
      set_setting: { Args: { p_key: string; p_value: Json }; Returns: undefined };
      set_site_media: {
        Args: { p_alt: string; p_key: string; p_path: string };
        Returns: undefined;
      };
      set_supplier_canonical_name: {
        Args: { p_supplier: string; p_variant: string };
        Returns: undefined;
      };
      set_supplier_product_stock: {
        Args: { p_stock_qty: number; p_supplier_product_id: string };
        Returns: Json;
      };
      setting: { Args: { p_key: string }; Returns: Json };
      setting_bool: { Args: { p_key: string }; Returns: boolean };
      settle_pool: { Args: { p_pool: string }; Returns: Json };
      shop_cart_add: { Args: { p_kind: string; p_qty?: number; p_ref: string }; Returns: Json };
      shop_cart_assert_qty: {
        Args: {
          p_kind: Database["public"]["Enums"]["shop_cart_kind"];
          p_max: number;
          p_min: number;
          p_qty: number;
          p_step: number;
          p_title: string;
        };
        Returns: undefined;
      };
      shop_cart_count: { Args: { p_org: string }; Returns: number };
      shop_cart_lines: {
        Args: Record<PropertyKey, never>;
        Returns: {
          available: boolean;
          created_at: string;
          currency: string;
          deposit_minor: number;
          deposit_pct: number;
          id: string;
          image_url: string;
          kind: string;
          max_qty: number;
          min_qty: number;
          pool_code: string;
          pool_id: string;
          product_id: string;
          qty: number;
          reason: string;
          ref_id: string;
          saved_for_later: boolean;
          slug: string;
          step_qty: number;
          title: string;
          unit: string;
          unit_price_minor: number;
        }[];
      };
      shop_cart_raise: { Args: { p_reason: string; p_title: string }; Returns: undefined };
      shop_cart_recheck: { Args: Record<PropertyKey, never>; Returns: Json };
      shop_cart_remove: { Args: { p_item: string }; Returns: Json };
      shop_cart_save_for_later: {
        Args: { p_item: string; p_line: string; p_saved: boolean };
        Returns: Json;
      };
      shop_cart_set_ship_to: { Args: { p_city?: string; p_country: string }; Returns: Json };
      shop_cart_source: {
        Args: {
          p_kind: Database["public"]["Enums"]["shop_cart_kind"];
          p_qty?: number;
          p_ref: string;
        };
        Returns: Record<string, unknown>;
      };
      shop_cart_stock: { Args: { p_product: string }; Returns: number };
      shop_cart_tier_price: {
        Args: { p_currency: string; p_product: string; p_qty: number };
        Returns: number;
      };
      shop_cart_to_quote: {
        Args: { p_org: string; p_product: string; p_qty: number };
        Returns: string;
      };
      shop_cart_update: { Args: { p_item: string; p_qty: number }; Returns: Json };
      shop_clean: { Args: { p: string; p_max: number }; Returns: string };
      shop_guard: { Args: Record<PropertyKey, never>; Returns: string };
      shop_member_can: { Args: Record<PropertyKey, never>; Returns: boolean };
      shop_personal_picks: {
        Args: { p_limit?: number };
        Returns: {
          product_id: string;
          reason: string;
        }[];
      };
      shop_record_view: { Args: { p_product: string }; Returns: undefined };
      shop_submit_rfq: {
        Args: {
          p_customisation?: string[];
          p_destination_city?: string;
          p_destination_country: string;
          p_idem?: string;
          p_incoterm?: string;
          p_notes?: string;
          p_product: string;
          p_quantity: number;
          p_target_price_cents?: number;
        };
        Returns: Json;
      };
      show_limit: { Args: Record<PropertyKey, never>; Returns: number };
      show_trgm: { Args: { "": string }; Returns: string[] };
      sku_status: {
        Args: { p_skus: string[] };
        Returns: {
          product_id: string;
          sku: string;
          state: string;
          supplier_id: string;
        }[];
      };
      skus_with_prefix: { Args: { p_prefix: string }; Returns: string[] };
      split_vat_inclusive: {
        Args: { p_doc_subtotal: number; p_doc_vat: number; p_gross_cents: number };
        Returns: {
          subtotal_part: number;
          vat_part: number;
        }[];
      };
      staff_aal_ok: { Args: Record<PropertyKey, never>; Returns: boolean };
      staff_approval_audit: {
        Args: {
          p_action: string;
          p_after: Omit<
            Database["public"]["Tables"]["staff_approvals"]["Row"],
            Database["public"]["Tables"]["staff_approvals"]["ComputedFields"]
          >;
          p_before: Omit<
            Database["public"]["Tables"]["staff_approvals"]["Row"],
            Database["public"]["Tables"]["staff_approvals"]["ComputedFields"]
          >;
          p_ip: unknown;
        };
        Returns: undefined;
      };
      staff_approval_decide: {
        Args: { p_approve: boolean; p_id: string; p_ip?: string; p_note?: string };
        Returns: Json;
      };
      staff_approval_ip: { Args: { p_ip: string }; Returns: unknown };
      staff_approval_limit_minor: { Args: Record<PropertyKey, never>; Returns: number };
      staff_approval_mark_executed: { Args: { p_id: string; p_ip?: string }; Returns: Json };
      staff_approval_ready: {
        Args: { p_amount_minor: number; p_kind: string; p_ref_id: string; p_ref_type: string };
        Returns: string;
      };
      staff_approval_request: {
        Args: {
          p_amount_minor: number;
          p_currency: string;
          p_details?: Json;
          p_ip?: string;
          p_kind: string;
          p_org?: string;
          p_reason: string;
          p_ref_id: string;
          p_ref_type: string;
        };
        Returns: Json;
      };
      staff_approval_usd: { Args: { p_amount: number; p_currency: string }; Returns: number };
      staff_approvals_readiness: { Args: Record<PropertyKey, never>; Returns: Json };
      staff_assistant_reply: {
        Args: { p_content: string; p_internal?: boolean; p_session: string };
        Returns: string;
      };
      staff_notifications_list: {
        Args: { p_before?: string; p_limit?: number; p_unread_only?: boolean };
        Returns: {
          body: string;
          created_at: string;
          for_role: string;
          id: string;
          kind: string;
          link: string;
          read_at: string;
          ref_id: string;
          ref_type: string;
          title: string;
        }[];
      };
      staff_notifications_mark_read: { Args: { p_ids?: string[] }; Returns: number };
      staff_notifications_unread_count: { Args: Record<PropertyKey, never>; Returns: number };
      staff_notifications_visible: {
        Args: Record<PropertyKey, never>;
        Returns: {
          actor_id: string | null;
          body: string | null;
          created_at: string;
          dedupe_key: string | null;
          id: string;
          kind: string;
          link: string | null;
          read_at: string | null;
          ref_id: string | null;
          ref_type: string | null;
          role_code: string | null;
          title: string;
          user_id: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "staff_notifications";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      staff_notify: {
        Args: {
          p_body?: string;
          p_dedupe?: string;
          p_kind: string;
          p_link?: string;
          p_ref_id?: string;
          p_ref_type?: string;
          p_role: string;
          p_title: string;
          p_user: string;
        };
        Returns: string;
      };
      staff_sees_org: { Args: { p_org: string }; Returns: boolean };
      start_assistant_session: { Args: { p_channel?: string; p_page?: string }; Returns: string };
      start_restore: {
        Args: { p_id: string };
        Returns: {
          approved_at: string | null;
          approved_by: string | null;
          approver_mfa_at: string | null;
          backup_id: string;
          code: string;
          created_at: string;
          error: string | null;
          finished_at: string | null;
          github_run_id: string | null;
          id: string;
          modules: string[];
          reason: string;
          records: NonNullable<Json>;
          report: Json | null;
          requested_by: string;
          requester_mfa_at: string | null;
          restore_type: string;
          started_at: string | null;
          status: Database["public"]["Enums"]["restore_status"];
          target: string;
          touches_money: boolean;
          trace_id: string | null;
          updated_at: string;
        };
        SetofOptions: {
          from: "*";
          to: "restore_requests";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      step6b_duty_edit: { Args: Record<PropertyKey, never>; Returns: boolean };
      step6b_duty_publish: { Args: Record<PropertyKey, never>; Returns: boolean };
      step6b_rate_card_read: { Args: Record<PropertyKey, never>; Returns: boolean };
      step6b_staff_read: { Args: Record<PropertyKey, never>; Returns: boolean };
      submit_bank_transfer: {
        Args: { p_amount_cents: number; p_bank_ref?: string; p_slip_path: string };
        Returns: string;
      };
      submit_dropship_bank_transfer: {
        Args: { p_amount_cents: number; p_bank_ref?: string; p_slip_path: string };
        Returns: string;
      };
      submit_duty_rate_version: { Args: { p_version_id: string }; Returns: Json };
      submit_import_job: { Args: { p_job: string }; Returns: Json };
      submit_import_run: { Args: { p_run: string }; Returns: Json };
      submit_kyc: {
        Args: {
          p_address: string;
          p_company: string;
          p_contact: string;
          p_email: string;
          p_phone: string;
          p_reg_no: string;
        };
        Returns: string;
      };
      submit_one_for_moderation: { Args: { p_product: string; p_reason: string }; Returns: string };
      submit_rfq: {
        Args: {
          p_destination_city?: string;
          p_destination_country?: string;
          p_details: string;
          p_idem?: string;
          p_incoterm?: string;
          p_needed_by?: string;
          p_product?: string;
          p_quantity: number;
          p_target_price_cents?: number;
          p_title: string;
        };
        Returns: string;
      };
      submit_supplier_application: { Args: { p: Json }; Returns: Json };
      subscribe_saas_plan: {
        Args: {
          p_idempotency_key?: string;
          p_method_kind?: string;
          p_org: string;
          p_payment_option?: string;
          p_plan_code: string;
        };
        Returns: Json;
      };
      supplier_delete_preview: { Args: { p_supplier: string }; Returns: Json };
      supplier_listings_live: { Args: { p_supplier: string }; Returns: boolean };
      svc_label: { Args: { p: string }; Returns: string };
      system_record_tracking: {
        Args: {
          p_description: string;
          p_location?: string;
          p_occurred_at?: string;
          p_provider_event: string;
          p_status: string;
          p_tracking_no: string;
        };
        Returns: boolean;
      };
      system_transition_order: {
        Args: {
          p_order: string;
          p_reason?: string;
          p_to: Database["public"]["Enums"]["order_status"];
        };
        Returns: undefined;
      };
      tag_seed_rows: { Args: Record<PropertyKey, never>; Returns: Json };
      take_over_session: { Args: { p_session: string }; Returns: string };
      test_rate_card_quote: {
        Args: {
          p_country: string;
          p_height_cm?: number;
          p_length_cm?: number;
          p_method: string;
          p_weight_g: number;
          p_width_cm?: number;
        };
        Returns: {
          billed_weight_g: number;
          box_weight_g: number;
          carrier_code: string;
          carrier_name: string;
          carrier_service_code: string;
          days_max: number;
          days_min: number;
          fuel_surcharge_bp: number;
          max_weight_g: number;
          method: string;
          over_max: boolean;
          price_cents: number;
          rate_card_id: string;
          remote_area_fee_may_apply: boolean;
          version: number;
          volumetric_divisor: number;
        }[];
      };
      tk_active_manager: { Args: { p_project: string }; Returns: string };
      tk_add_drawing_version: {
        Args: { p_file_name: string; p_message?: string; p_path: string; p_project: string };
        Returns: Json;
      };
      tk_add_factory_quote: {
        Args: {
          p_lines: Json;
          p_notes: string;
          p_project: string;
          p_supplier_name: string;
          p_supplier_ref: string;
          p_valid_until: string;
        };
        Returns: string;
      };
      tk_add_handover_item: { Args: { p_label: string; p_project: string }; Returns: string };
      tk_add_inspection_photo: {
        Args: { p_inspection: string; p_item?: string; p_path: string; p_photo: string };
        Returns: Json;
      };
      tk_add_project_document: {
        Args: {
          p_file_name: string;
          p_kind: string;
          p_path: string;
          p_project: string;
          p_section: string;
          p_shipment?: string;
          p_title: string;
        };
        Returns: Json;
      };
      tk_add_shipment_event: {
        Args: {
          p_description: string;
          p_happened_at: string;
          p_location: string;
          p_shipment: string;
          p_status: string;
        };
        Returns: number;
      };
      tk_add_trip_passport: {
        Args: {
          p_full_name: string;
          p_id: string;
          p_path: string;
          p_position: number;
          p_trip: string;
        };
        Returns: Json;
      };
      tk_am_waiver_threshold_cents: { Args: Record<PropertyKey, never>; Returns: number };
      tk_balance_state: { Args: { p_project: string }; Returns: string };
      tk_cancel_inspection: {
        Args: { p_inspection: string; p_reason: string };
        Returns: undefined;
      };
      tk_cancel_shipment: { Args: { p_reason: string; p_shipment: string }; Returns: undefined };
      tk_cancel_trip: { Args: { p_reason: string; p_trip: string }; Returns: undefined };
      tk_comment_drawing: { Args: { p_body: string; p_version: string }; Returns: number };
      tk_complete_trip: { Args: { p_report: string; p_trip: string }; Returns: undefined };
      tk_confirm_trip: {
        Args: {
          p_guide_name?: string;
          p_itinerary: string;
          p_staff_notes?: string;
          p_trip: string;
        };
        Returns: undefined;
      };
      tk_create_inspection: {
        Args: {
          p_brief: string;
          p_factory_address: string;
          p_factory_name: string;
          p_items: Json;
          p_kind: string;
          p_project: string;
          p_use_phase_fee?: boolean;
        };
        Returns: Json;
      };
      tk_create_shipment: {
        Args: {
          p_booking_ref: string;
          p_carrier: string;
          p_container_no: string;
          p_destination: string;
          p_eta: string;
          p_etd: string;
          p_mode: string;
          p_origin: string;
          p_project: string;
          p_staff_note?: string;
          p_tracking_no: string;
        };
        Returns: Json;
      };
      tk_dashboard: { Args: Record<PropertyKey, never>; Returns: Json };
      tk_decide_client_quote: {
        Args: { p_comment?: string; p_decision: string; p_quote: string };
        Returns: Json;
      };
      tk_decide_drawing: {
        Args: { p_comment?: string; p_decision: string; p_version: string };
        Returns: Json;
      };
      tk_decide_fee: {
        Args: { p_decision: string; p_fee: string; p_reason?: string };
        Returns: Json;
      };
      tk_decide_inspection_fee: {
        Args: { p_decision: string; p_fee: string; p_reason?: string };
        Returns: Json;
      };
      tk_decide_trip_fee: {
        Args: { p_decision: string; p_fee: string; p_reason?: string };
        Returns: Json;
      };
      tk_delete_trip_passport: { Args: { p_id: string }; Returns: string };
      tk_deposit_pct: { Args: Record<PropertyKey, never>; Returns: number };
      tk_deposit_pct_custom: { Args: Record<PropertyKey, never>; Returns: number };
      tk_discard_quote_draft: { Args: { p_quote: string }; Returns: undefined };
      tk_doc_can_upload: { Args: { p_folder: string }; Returns: boolean };
      tk_doc_editor_check: {
        Args: { p_division: string; p_org: string; p_status: string };
        Returns: undefined;
      };
      tk_doc_file_visible: { Args: { p_name: string }; Returns: boolean };
      tk_doc_orphan_removable: { Args: { p_name: string }; Returns: boolean };
      tk_document_kind_label: { Args: { p_kind: string }; Returns: string };
      tk_drawing_can_upload: { Args: { p_folder: string }; Returns: boolean };
      tk_drawing_file_visible: { Args: { p_name: string }; Returns: boolean };
      tk_drawing_orphan_removable: { Args: { p_name: string }; Returns: boolean };
      tk_fee_activated: { Args: { p_fee: string; p_replaced: string }; Returns: undefined };
      tk_fee_is_paid: { Args: { p_document: string }; Returns: boolean };
      tk_import_catalogue: {
        Args: { p_apply?: boolean; p_replace_ids?: string[]; p_rows: Json };
        Returns: {
          action: string;
          changes: Json;
          project_id: string;
          reason: string;
          row_no: number;
        }[];
      };
      tk_init_stages: { Args: { p_at: string; p_project: string }; Returns: undefined };
      tk_inspection_can_upload: {
        Args: { p_inspection: string; p_project: string };
        Returns: boolean;
      };
      tk_inspection_fee_activated: {
        Args: { p_fee: string; p_replaced: string };
        Returns: undefined;
      };
      tk_inspection_file_visible: { Args: { p_name: string }; Returns: boolean };
      tk_inspection_label: { Args: { p_kind: string; p_round: number }; Returns: string };
      tk_inspection_orphan_removable: { Args: { p_name: string }; Returns: boolean };
      tk_inspection_paid: { Args: { p_inspection: string }; Returns: boolean };
      tk_inspector_job: { Args: { p_inspection: string }; Returns: Json };
      tk_is_inspector: { Args: { p_user: string }; Returns: boolean };
      tk_is_project_customer: { Args: { p_project: string }; Returns: boolean };
      tk_is_project_manager: { Args: { p_project: string }; Returns: boolean };
      tk_issue_balance_invoice: { Args: { p_project: string }; Returns: Json };
      tk_issue_fee_proforma: {
        Args: { p_amount_cents: number; p_project: string; p_service: string; p_stage: string };
        Returns: string;
      };
      tk_issue_project_proforma: {
        Args: {
          p_amount_cents: number;
          p_label: string;
          p_project: string;
          p_ref_type: string;
          p_stage: string;
        };
        Returns: string;
      };
      tk_json_int: { Args: { p: Json; p_key: string }; Returns: number };
      tk_link_legacy_projects: { Args: { p_org: string }; Returns: number };
      tk_list_fee_approvals: {
        Args: { p_decided_limit?: number };
        Returns: {
          active_cents: number;
          amount_cents: number;
          approved_at: string;
          approved_by_name: string;
          client_name: string;
          currency: string;
          id: string;
          note: string;
          project_code: string;
          project_id: string;
          project_title: string;
          proposed_at: string;
          proposed_by: string;
          proposed_by_name: string;
          reject_reason: string;
          rejected_at: string;
          rejected_by_name: string;
          service_name: string;
          stage: string;
          starting_cents: number;
          status: string;
          version: number;
        }[];
      };
      tk_list_inspection_fee_approvals: {
        Args: Record<PropertyKey, never>;
        Returns: {
          amount_cents: number;
          client_name: string;
          id: string;
          kind: string;
          note: string;
          project_code: string;
          project_title: string;
          proposed_at: string;
          proposed_by: string;
          proposed_by_name: string;
          round: number;
          service_name: string;
          starting_cents: number;
          version: number;
        }[];
      };
      tk_list_project_fees: {
        Args: { p_project: string };
        Returns: {
          amount_cents: number;
          approved_at: string;
          approved_by: string;
          approved_by_name: string;
          currency: string;
          document_id: string;
          document_number: string;
          document_status: string;
          effective_from: string;
          id: string;
          needs_approval: boolean;
          note: string;
          paid: boolean;
          paid_cents: number;
          proposed_at: string;
          proposed_by: string;
          proposed_by_name: string;
          reject_reason: string;
          rejected_at: string;
          rejected_by_name: string;
          service_code: string;
          service_name: string;
          stage: string;
          starting_cents: number;
          status: string;
          superseded_at: string;
          version: number;
          withdrawn_at: string;
        }[];
      };
      tk_list_trip_fee_approvals: {
        Args: Record<PropertyKey, never>;
        Returns: {
          amount_cents: number;
          client_name: string;
          id: string;
          note: string;
          project_code: string;
          project_title: string;
          proposed_at: string;
          proposed_by: string;
          proposed_by_name: string;
          starting_cents: number;
          trip_label: string;
          version: number;
        }[];
      };
      tk_manager_candidates: {
        Args: Record<PropertyKey, never>;
        Returns: {
          full_name: string;
          user_id: string;
        }[];
      };
      tk_move_project_stage: {
        Args: { p_message?: string; p_project: string; p_to_stage: string };
        Returns: undefined;
      };
      tk_my_inspections: { Args: Record<PropertyKey, never>; Returns: Json };
      tk_my_managed_projects: { Args: Record<PropertyKey, never>; Returns: string[] };
      tk_names_supplier: { Args: { p_project: string; p_text: string }; Returns: boolean };
      tk_override_psi: { Args: { p_inspection: string; p_reason: string }; Returns: undefined };
      tk_passport_can_upload: { Args: { p_project: string; p_trip: string }; Returns: boolean };
      tk_passport_file_visible: { Args: { p_name: string }; Returns: boolean };
      tk_passport_orphan_removable: { Args: { p_name: string }; Returns: boolean };
      tk_passport_retention_days: { Args: Record<PropertyKey, never>; Returns: number };
      tk_passport_staff_ok: { Args: { p_project: string }; Returns: boolean };
      tk_project_contact: { Args: { p_project: string }; Returns: Json };
      tk_project_manager_name: { Args: { p_project: string }; Returns: string };
      tk_propose_fee: {
        Args: {
          p_amount_cents: number;
          p_note?: string;
          p_project: string;
          p_service: string;
          p_stage: string;
        };
        Returns: Json;
      };
      tk_propose_inspection_fee: {
        Args: { p_amount_cents: number; p_inspection: string; p_note?: string };
        Returns: Json;
      };
      tk_propose_trip_fee: {
        Args: { p_amount_cents: number; p_note?: string; p_trip: string };
        Returns: Json;
      };
      tk_publish_inspection: {
        Args: { p_hide_photos?: string[]; p_inspection: string; p_summary: string };
        Returns: undefined;
      };
      tk_purge_trip_passports: { Args: { p_days?: number }; Returns: string[] };
      tk_purge_trip_passports_by_setting: { Args: Record<PropertyKey, never>; Returns: string[] };
      tk_release_project_document: { Args: { p_document: string }; Returns: undefined };
      tk_remove_handover_item: { Args: { p_item: string }; Returns: undefined };
      tk_remove_inspection_photo: { Args: { p_photo: string }; Returns: string };
      tk_remove_project_document: { Args: { p_document: string }; Returns: string };
      tk_report_fees_by_service: {
        Args: { p_from?: string; p_include_test?: boolean; p_to?: string };
        Returns: {
          issued_cents: number;
          issued_count: number;
          outstanding_cents: number;
          paid_cents: number;
          period: string;
          service_key: string;
          service_name: string;
          void_count: number;
        }[];
      };
      tk_report_funnel: {
        Args: { p_from?: string; p_include_test?: boolean; p_to?: string };
        Returns: {
          cancelled_here: number;
          completed_here: number;
          on_hold_now: number;
          open_now: number;
          reached: number;
          seq: number;
          stage: string;
          stage_name: string;
        }[];
      };
      tk_report_inspector_load: {
        Args: { p_from?: string; p_include_test?: boolean; p_to?: string };
        Returns: {
          awaiting_review: number;
          due_7_days: number;
          inspector_id: string;
          inspector_name: string;
          next_on: string;
          open_jobs: number;
          overdue: number;
          published_in_period: number;
        }[];
      };
      tk_report_ok: { Args: Record<PropertyKey, never>; Returns: boolean };
      tk_report_unpaid_ageing: {
        Args: { p_include_test?: boolean };
        Returns: {
          bucket: string;
          oldest_days: number;
          open_count: number;
          outstanding_cents: number;
          sort: number;
        }[];
      };
      tk_report_unpaid_list: {
        Args: { p_include_test?: boolean };
        Returns: {
          age_days: number;
          amount_cents: number;
          client_name: string;
          document_id: string;
          issued_at: string;
          number: string;
          outstanding_cents: number;
          paid_cents: number;
          project_code: string;
          service_name: string;
        }[];
      };
      tk_request_trip: {
        Args: {
          p_airport_pickups: number;
          p_car_days: number;
          p_end: string;
          p_hotel_help: boolean;
          p_message?: string;
          p_project: string;
          p_start: string;
          p_travellers: number;
          p_visa_letters: number;
        };
        Returns: Json;
      };
      tk_return_inspection: {
        Args: { p_inspection: string; p_reason: string };
        Returns: undefined;
      };
      tk_save_client_quote: {
        Args: { p_lines: Json; p_message: string; p_project: string; p_valid_until: string };
        Returns: Json;
      };
      tk_schedule_inspection: {
        Args: { p_inspection: string; p_inspector: string; p_on: string };
        Returns: undefined;
      };
      tk_send_client_quote: { Args: { p_quote: string }; Returns: Json };
      tk_set_am_waiver_threshold: { Args: { p_cents: number }; Returns: undefined };
      tk_set_deposit_pct: { Args: { p_pct: number }; Returns: undefined };
      tk_set_deposit_pct_custom: { Args: { p_pct: number }; Returns: undefined };
      tk_set_extra_traveller_price: { Args: { p_cents: number }; Returns: undefined };
      tk_set_handover_item_done: {
        Args: { p_document?: string; p_done: boolean; p_item: string };
        Returns: undefined;
      };
      tk_set_passport_retention_days: { Args: { p_days: number }; Returns: undefined };
      tk_set_project_cover: {
        Args: { p_from: string; p_project: string; p_to: string; p_user: string };
        Returns: undefined;
      };
      tk_set_project_custom: {
        Args: { p_custom: boolean; p_project: string; p_reason: string };
        Returns: Json;
      };
      tk_set_project_manager: { Args: { p_project: string; p_user: string }; Returns: undefined };
      tk_set_project_status: {
        Args: { p_project: string; p_reason?: string; p_status: string };
        Returns: undefined;
      };
      tk_set_stage_due: {
        Args: { p_due: string; p_project: string; p_stage: string };
        Returns: undefined;
      };
      tk_settings: { Args: Record<PropertyKey, never>; Returns: Json };
      tk_shipment_status_label: { Args: { p_status: string }; Returns: string };
      tk_sign_handover: {
        Args: { p_comment?: string; p_project: string; p_signed_name: string };
        Returns: Json;
      };
      tk_staff_can_edit: { Args: { p_division: string }; Returns: boolean };
      tk_staff_can_view: { Args: { p_project: string }; Returns: boolean };
      tk_staff_drawings: { Args: { p_project: string }; Returns: Json };
      tk_staff_inspections: { Args: { p_project: string }; Returns: Json };
      tk_staff_quotes: { Args: { p_project: string }; Returns: Json };
      tk_staff_shipping: { Args: { p_project: string }; Returns: Json };
      tk_staff_trips: { Args: { p_project: string }; Returns: Json };
      tk_start_inspection: { Args: { p_inspection: string }; Returns: Json };
      tk_submit_enquiry: {
        Args: {
          p_budget_cents: number;
          p_catalogue_project: string;
          p_city: string;
          p_country: string;
          p_floor_area_m2: number;
          p_org: string;
          p_plan: string;
          p_target_open_on: string;
          p_title: string;
        };
        Returns: Json;
      };
      tk_submit_inspection: {
        Args: { p_inspection: string; p_report: Json; p_submission: string };
        Returns: Json;
      };
      tk_supersede_fee: {
        Args: { p_project: string; p_service: string; p_stage: string };
        Returns: string;
      };
      tk_supersede_inspection_fee: { Args: { p_inspection: string }; Returns: string };
      tk_supersede_trip_fee: { Args: { p_trip: string }; Returns: string };
      tk_t7_notify: {
        Args: {
          p_body: string;
          p_dedupe: string;
          p_division: string;
          p_link: string;
          p_org: string;
          p_title: string;
          p_user: string;
        };
        Returns: undefined;
      };
      tk_t7_proforma_label: { Args: { p_title: string }; Returns: string };
      tk_t7_proformas: {
        Args: { p_include_test: boolean };
        Returns: {
          amount_cents: number;
          division_id: string;
          document_id: string;
          issued_at: string;
          number: string;
          org_id: string;
          paid_cents: number;
          project_code: string;
          project_id: string;
          service_key: string;
          service_name: string;
          status: string;
        }[];
      };
      tk_t7_staff_recipients: { Args: { p_division: string }; Returns: string[] };
      tk_trip_estimate: {
        Args: {
          p_airport_pickups: number;
          p_car_days: number;
          p_end: string;
          p_hotel_help: boolean;
          p_start: string;
          p_travellers: number;
          p_visa_letters: number;
        };
        Returns: Json;
      };
      tk_trip_fee_activated: { Args: { p_fee: string; p_replaced: string }; Returns: undefined };
      tk_trip_label: { Args: { p_trip: string }; Returns: string };
      tk_update_shipment: {
        Args: {
          p_booking_ref: string;
          p_carrier: string;
          p_container_no: string;
          p_destination: string;
          p_eta: string;
          p_etd: string;
          p_origin: string;
          p_shipment: string;
          p_staff_note?: string;
          p_tracking_no: string;
        };
        Returns: undefined;
      };
      tk_usd: { Args: { p_cents: number }; Returns: string };
      tk_void_fee_document: { Args: { p_document: string }; Returns: undefined };
      tk_waive_drawing_fee: { Args: { p_extra: string; p_reason: string }; Returns: undefined };
      tk_withdraw_client_quote: { Args: { p_quote: string; p_reason: string }; Returns: undefined };
      tk_withdraw_fee: { Args: { p_fee: string }; Returns: undefined };
      tk_withdraw_inspection_fee: { Args: { p_fee: string }; Returns: undefined };
      tk_withdraw_project_document: {
        Args: { p_document: string; p_reason: string };
        Returns: undefined;
      };
      tk_withdraw_trip_fee: { Args: { p_fee: string }; Returns: undefined };
      trace_rows: { Args: { p_trace: string }; Returns: Json };
      tracking_event_public_label: { Args: { p_status: string }; Returns: Json };
      tracking_events_public: { Args: { p_shipment: string }; Returns: Json };
      transfer_reason_label: { Args: { p_reason: string; p_text: string }; Returns: string };
      transition_campaign: {
        Args: {
          p_id: string;
          p_reason?: string;
          p_to: Database["public"]["Enums"]["campaign_status"];
        };
        Returns: undefined;
      };
      transition_order: {
        Args: {
          p_order: string;
          p_reason?: string;
          p_to: Database["public"]["Enums"]["order_status"];
        };
        Returns: undefined;
      };
      transition_product: {
        Args: {
          p_product: string;
          p_reason?: string;
          p_to: Database["public"]["Enums"]["product_status"];
        };
        Returns: undefined;
      };
      transition_service_request: {
        Args: {
          p_id: string;
          p_reason?: string;
          p_to: Database["public"]["Enums"]["service_request_status"];
        };
        Returns: undefined;
      };
      try_uuid: { Args: { p: string }; Returns: string };
      turnkey_uuid: { Args: { p_line?: number; p_slug: string; p_tier: number }; Returns: string };
      uae_vat_json: {
        Args: {
          p_entity: string;
          p_label: string;
          p_rate_bp: number;
          p_sub: number;
          p_vat: number;
        };
        Returns: Json;
      };
      unverify_item_hs_code: { Args: { p_item_id: string; p_reason?: string }; Returns: Json };
      update_backup_settings: { Args: { p_settings: Json }; Returns: undefined };
      update_dropship_item_master: {
        Args: {
          p_box_h_cm?: number;
          p_box_l_cm?: number;
          p_box_w_cm?: number;
          p_has_battery?: boolean;
          p_has_liquid?: boolean;
          p_has_magnet?: boolean;
          p_has_powder?: boolean;
          p_hs_code?: string;
          p_is_fragile?: boolean;
          p_item_id: string;
          p_origin_country?: string;
          p_weight_g?: number;
        };
        Returns: Json;
      };
      update_shipment_bl: {
        Args: {
          p_bl_consignee?: string;
          p_bl_number?: string;
          p_bl_type?: string;
          p_shipment: string;
        };
        Returns: Json;
      };
      update_staff_security: { Args: { p_settings: Json }; Returns: undefined };
      upsert_duty_rate_entry: {
        Args: {
          p_applies_to: string;
          p_country: string;
          p_de_minimis_cents: number;
          p_duty_bp: number;
          p_hs_prefix: string;
          p_source: string;
          p_status: string;
          p_tax_bp: number;
          p_version_id: string;
        };
        Returns: string;
      };
      user_is_staff: { Args: { p_user: string }; Returns: boolean };
      vat_output_account: { Args: { p_currency?: string }; Returns: string };
      verify_item_hs_code: {
        Args: { p_hs_code?: string; p_item_id: string; p_note?: string };
        Returns: Json;
      };
      wallet_account: { Args: { p_currency?: string; p_org: string }; Returns: string };
      wallet_available: { Args: { p_currency?: string; p_org: string }; Returns: number };
      wallet_balance: { Args: { p_currency?: string; p_org: string }; Returns: number };
      wallet_charge: {
        Args: {
          p_amount: number;
          p_currency?: string;
          p_idem: string;
          p_memo: string;
          p_org: string;
          p_ref_id?: string;
          p_ref_type?: string;
          p_stream: string;
        };
        Returns: string;
      };
      wallet_credit_limit: { Args: { p_currency?: string; p_org: string }; Returns: number };
      warehouse_can_edit: { Args: Record<PropertyKey, never>; Returns: boolean };
      warehouse_update_shipment: {
        Args: {
          p_carrier_code?: string;
          p_id: string;
          p_parcels?: number;
          p_status?: Database["public"]["Enums"]["shipment_status"];
          p_tracking_no?: string;
          p_weight_kg?: number;
        };
        Returns: undefined;
      };
      wh_add_evidence: { Args: { p_kind: string; p_order: string; p_path: string }; Returns: Json };
      wh_add_serials: { Args: { p_lot: string; p_serials: string[] }; Returns: number };
      wh_add_staff: {
        Args: { p_email: string; p_role: string; p_warehouse: string };
        Returns: Json;
      };
      wh_add_to_bin: {
        Args: {
          p_bin: string;
          p_item: string;
          p_lot: string;
          p_pallet: string;
          p_qty: number;
          p_wh: string;
        };
        Returns: undefined;
      };
      wh_allocate: { Args: { p_order: string }; Returns: string };
      wh_approve_lot: { Args: { p_lot: string; p_qty: number; p_reason: string }; Returns: Json };
      wh_asn_check_received: { Args: { p_asn: string }; Returns: boolean };
      wh_asn_detail: { Args: { p_ref: string }; Returns: Json };
      wh_assert_store_order_open: { Args: { p_store_order: string }; Returns: undefined };
      wh_bench_assert: {
        Args: { p_bench: string; p_grams?: number; p_warehouse: string };
        Returns: string;
      };
      wh_book_slot: {
        Args: {
          p_asn?: string;
          p_date: string;
          p_dock: string;
          p_end: string;
          p_note?: string;
          p_start: string;
          p_warehouse: string;
        };
        Returns: string;
      };
      wh_can: { Args: { p_action: string; p_warehouse: string }; Returns: boolean };
      wh_can_any: { Args: { p_action: string }; Returns: boolean };
      wh_can_manage_clients: { Args: Record<PropertyKey, never>; Returns: boolean };
      wh_cancel_asn: { Args: { p_id: string; p_reason?: string }; Returns: undefined };
      wh_cancel_order: { Args: { p_order: string; p_reason: string }; Returns: undefined };
      wh_cancel_slot: { Args: { p_reason: string; p_slot: string }; Returns: undefined };
      wh_cancel_transfer: { Args: { p_id: string; p_reason: string }; Returns: undefined };
      wh_carrier_pick: {
        Args: {
          p_country: string;
          p_dg: string[];
          p_version?: string;
          p_warehouse: string;
          p_weight_g: number;
        };
        Returns: Json;
      };
      wh_carrier_rule_text: {
        Args: { p_countries: string[]; p_max: number; p_min: number; p_type: string };
        Returns: string;
      };
      wh_carrier_version_json: {
        Args: {
          v: Omit<
            Database["public"]["Tables"]["wh_carrier_rule_versions"]["Row"],
            Database["public"]["Tables"]["wh_carrier_rule_versions"]["ComputedFields"]
          >;
        };
        Returns: Json;
      };
      wh_carriers_board: { Args: { p_warehouse?: string }; Returns: Json };
      wh_check_client_order: { Args: { p_order: Json; p_org: string }; Returns: Json };
      wh_check_in: { Args: { p_slot: string }; Returns: undefined };
      wh_claim_my_application: { Args: Record<PropertyKey, never>; Returns: string };
      wh_count_line: {
        Args: {
          p_damaged: number;
          p_good: number;
          p_line: string;
          p_note?: string;
          p_photos?: string[];
        };
        Returns: Json;
      };
      wh_counts_board: { Args: { p_warehouse?: string }; Returns: Json };
      wh_create_asn: {
        Args: {
          p_cartons: number;
          p_expected_date: string;
          p_lines: Json;
          p_note: string;
          p_org: string;
          p_pallets: number;
          p_source?: string;
          p_warehouse: string;
        };
        Returns: Json;
      };
      wh_create_bin: {
        Args: { p_code: string; p_warehouse: string; p_zone?: string };
        Returns: string;
      };
      wh_create_bin_range: {
        Args: {
          p_bin_from: number;
          p_bin_to: number;
          p_rack: string;
          p_row_from: number;
          p_row_to: number;
          p_warehouse: string;
          p_zone?: string;
        };
        Returns: Json;
      };
      wh_create_client_order: {
        Args: { p_order: Json; p_org: string; p_source?: string };
        Returns: Json;
      };
      wh_create_client_orders: {
        Args: { p_orders: Json; p_org: string; p_source?: string };
        Returns: Json;
      };
      wh_create_pallet: {
        Args: { p_asn?: string; p_note?: string; p_org?: string; p_warehouse: string };
        Returns: Json;
      };
      wh_create_support_request: {
        Args: {
          p_attachments?: Json;
          p_body: string;
          p_kind: string;
          p_org: string;
          p_ref?: string;
          p_subject: string;
        };
        Returns: Json;
      };
      wh_create_transfer: {
        Args: { p_from: string; p_lines: Json; p_note?: string; p_to: string };
        Returns: Json;
      };
      wh_customs_check: { Args: { p_parcel: string }; Returns: Json };
      wh_dashboard: { Args: { p_warehouse?: string }; Returns: Json };
      wh_decide_application: {
        Args: { p_decision: string; p_id: string; p_reason?: string };
        Returns: Json;
      };
      wh_decide_carrier_rules: {
        Args: { p_decision: string; p_id: string; p_reason?: string };
        Returns: Json;
      };
      wh_decide_rates: {
        Args: { p_decision: string; p_id: string; p_reason?: string };
        Returns: undefined;
      };
      wh_dg_kinds: { Args: { p_item: string }; Returns: string[] };
      wh_dispatch_board: { Args: { p_warehouse?: string }; Returns: Json };
      wh_dispatch_cancel: { Args: { p_dispatch: string; p_reason: string }; Returns: undefined };
      wh_dispatch_close: {
        Args: { p_dispatch: string; p_handed_to: string; p_manifest_no?: string };
        Returns: Json;
      };
      wh_dispatch_open: { Args: { p_account: string }; Returns: Json };
      wh_dispatch_remove: { Args: { p_dispatch: string; p_shipment: string }; Returns: undefined };
      wh_dispatch_scan: { Args: { p_dispatch: string; p_scan: string }; Returns: Json };
      wh_dispatch_transfer: { Args: { p_id: string }; Returns: Json };
      wh_dock_board: { Args: { p_day?: string; p_warehouse?: string }; Returns: Json };
      wh_dropship_is_ready: { Args: { p_store_order: string }; Returns: boolean };
      wh_env_is_staging: { Args: Record<PropertyKey, never>; Returns: boolean };
      wh_evidence_board: { Args: { p_q?: string; p_warehouse?: string }; Returns: Json };
      wh_evidence_can_read: { Args: { p_name: string }; Returns: boolean };
      wh_evidence_can_upload: { Args: { p_name: string }; Returns: boolean };
      wh_exception_actions: {
        Args: {
          e: Omit<
            Database["public"]["Tables"]["wh_exceptions"]["Row"],
            Database["public"]["Tables"]["wh_exceptions"]["ComputedFields"]
          >;
        };
        Returns: string[];
      };
      wh_exception_assign: { Args: { p_exception: string; p_owner?: string }; Returns: Json };
      wh_exception_held: {
        Args: {
          e: Omit<
            Database["public"]["Tables"]["wh_exceptions"]["Row"],
            Database["public"]["Tables"]["wh_exceptions"]["ComputedFields"]
          >;
        };
        Returns: boolean;
      };
      wh_exception_open: {
        Args: {
          p_asn: string;
          p_kind: string;
          p_lot: string;
          p_order: string;
          p_org: string;
          p_parcel: string;
          p_title: string;
          p_wh: string;
        };
        Returns: string;
      };
      wh_exception_raise: {
        Args: {
          p_asn_code?: string;
          p_kind: string;
          p_order_code?: string;
          p_title: string;
          p_warehouse: string;
        };
        Returns: Json;
      };
      wh_exception_resolve: {
        Args: { p_action: string; p_exception: string; p_qty?: number; p_resolution: string };
        Returns: Json;
      };
      wh_exceptions_board: {
        Args: { p_kind?: string; p_status?: string; p_warehouse?: string };
        Returns: Json;
      };
      wh_exceptions_resolve_where: {
        Args: {
          p_action: string;
          p_default: string;
          p_id: string;
          p_kind: string[];
          p_where: string;
        };
        Returns: undefined;
      };
      wh_freight_add: { Args: { p_order_code: string; p_pallet: string }; Returns: Json };
      wh_freight_close: {
        Args: {
          p_gross_g: number;
          p_height_mm: number;
          p_length_mm: number;
          p_pallet: string;
          p_width_mm: number;
        };
        Returns: Json;
      };
      wh_freight_create: { Args: { p_destination: string; p_warehouse: string }; Returns: Json };
      wh_freight_dispatch: {
        Args: { p_forwarder: string; p_pallet: string; p_reference?: string };
        Returns: Json;
      };
      wh_freight_label_printed: {
        Args: { p_copies: number; p_pallet: string };
        Returns: undefined;
      };
      wh_freight_remove: { Args: { p_order: string; p_pallet: string }; Returns: undefined };
      wh_freight_reopen: { Args: { p_pallet: string; p_reason: string }; Returns: undefined };
      wh_import_dropship_order: { Args: { p_store_order: string }; Returns: Json };
      wh_insert_client_order: {
        Args: { p_checked: Json; p_org: string; p_source: string };
        Returns: Json;
      };
      wh_invoice_access: { Args: Record<PropertyKey, never>; Returns: Json };
      wh_invoice_board: { Args: { p_month: string }; Returns: Json };
      wh_invoice_can_issue: { Args: Record<PropertyKey, never>; Returns: boolean };
      wh_invoice_can_preview: { Args: Record<PropertyKey, never>; Returns: boolean };
      wh_invoice_compute: { Args: { p_month: string; p_org: string }; Returns: Json };
      wh_invoice_issue: { Args: { p_month: string; p_org: string }; Returns: Json };
      wh_invoice_json: {
        Args: {
          i: Omit<
            Database["public"]["Tables"]["wh_invoices"]["Row"],
            Database["public"]["Tables"]["wh_invoices"]["ComputedFields"]
          >;
          p_staff: boolean;
        };
        Returns: Json;
      };
      wh_invoice_preview: { Args: { p_month: string; p_org: string }; Returns: Json };
      wh_is_client_member: { Args: { p_org: string }; Returns: boolean };
      wh_item_label: { Args: { p_item: string }; Returns: Json };
      wh_label_board: { Args: { p_warehouse?: string }; Returns: Json };
      wh_label_confirm: {
        Args: { p_order_code: string; p_parcel_seq?: number; p_scan: string };
        Returns: Json;
      };
      wh_label_json: {
        Args: {
          s: Omit<
            Database["public"]["Tables"]["wh_shipments"]["Row"],
            Database["public"]["Tables"]["wh_shipments"]["ComputedFields"]
          >;
        };
        Returns: Json;
      };
      wh_label_parcel_check: {
        Args: { p_parcel: string };
        Returns: {
          battery_mark: boolean;
          bench_id: string | null;
          box_id: string | null;
          closed_at: string | null;
          closed_by: string | null;
          created_at: string;
          created_by: string | null;
          expected_weight_g: number | null;
          id: string;
          measured_weight_g: number | null;
          order_id: string;
          override_at: string | null;
          override_attempts: number;
          override_by: string | null;
          override_locked_at: string | null;
          override_reason: string | null;
          override_weight_g: number | null;
          seq: number;
          source: string;
          status: string;
          tolerance_g: number | null;
          updated_at: string;
          warehouse_code: string;
          weighed_by: string | null;
        };
        SetofOptions: {
          from: "*";
          to: "wh_parcels";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      wh_label_plan: { Args: { p_parcel: string }; Returns: Json };
      wh_label_printed: { Args: { p_shipment: string }; Returns: undefined };
      wh_label_record: {
        Args: {
          p_label_path: string;
          p_parcel: string;
          p_reason: string;
          p_rule_version: string;
          p_service: string;
          p_tracking_no: string;
        };
        Returns: Json;
      };
      wh_label_void: { Args: { p_reason: string; p_shipment: string }; Returns: Json };
      wh_labels_can_upload: { Args: { p_name: string }; Returns: boolean };
      wh_legacy_status: { Args: { p_status: string }; Returns: string };
      wh_link_application: { Args: { p_id: string }; Returns: string };
      wh_link_my_application: { Args: { p_code: string }; Returns: boolean };
      wh_list_asns: { Args: { p_warehouse?: string }; Returns: Json };
      wh_list_rate_versions: {
        Args: Record<PropertyKey, never>;
        Returns: {
          approved_by: string | null;
          created_at: string;
          effective_from: string | null;
          id: string;
          min_monthly_cents: number | null;
          note: string | null;
          pick_pack_extra_cents: number | null;
          pick_pack_first_cents: number | null;
          plan_code: string;
          proposed_by: string;
          receiving_per_carton_cents: number | null;
          reject_reason: string | null;
          returns_per_item_cents: number | null;
          status: string;
          storage_per_cbm_month_cents: number | null;
          storage_per_pallet_month_cents: number | null;
          version: number;
          warehouse_code: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "wh_rate_versions";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      wh_list_staff: {
        Args: { p_warehouse?: string };
        Returns: {
          created_at: string;
          email: string;
          full_name: string;
          role: string;
          suspend_reason: string;
          suspended_at: string;
          user_id: string;
          warehouse_code: string;
          warehouse_name: string;
        }[];
      };
      wh_log_label_print: {
        Args: { p_copies: number; p_kind: string; p_refs: string[]; p_warehouse: string };
        Returns: number;
      };
      wh_lot_free: { Args: { p_lot: string }; Returns: number };
      wh_material_count: {
        Args: { p_counted: number; p_material: string; p_reason: string };
        Returns: Json;
      };
      wh_material_post: {
        Args: {
          p_kind: string;
          p_material: string;
          p_order: string;
          p_parcel: string;
          p_qty: number;
          p_reason: string;
          p_usage: string;
        };
        Returns: string;
      };
      wh_material_receive: {
        Args: { p_material: string; p_note?: string; p_qty: number };
        Returns: Json;
      };
      wh_material_use: {
        Args: {
          p_material: string;
          p_order: string;
          p_parcel: string;
          p_qty: number;
          p_reason: string;
          p_source: string;
        };
        Returns: string;
      };
      wh_material_void_internal: {
        Args: { p_reason: string; p_usage: string };
        Returns: undefined;
      };
      wh_materials_board: { Args: { p_warehouse?: string }; Returns: Json };
      wh_month_start: { Args: { p_month: string }; Returns: string };
      wh_move_bin_stock: {
        Args: {
          p_from_bin: string;
          p_item: string;
          p_lot: string;
          p_qty: number;
          p_reason: string;
          p_to_bin: string;
        };
        Returns: Json;
      };
      wh_move_pallet: {
        Args: { p_pallet: string; p_reason: string; p_to_bin: string };
        Returns: Json;
      };
      wh_multi_parcel: { Args: { p_ref: string }; Returns: Json };
      wh_multi_parcel_queue: { Args: { p_warehouse?: string }; Returns: Json };
      wh_my_warehouses: {
        Args: Record<PropertyKey, never>;
        Returns: {
          city: string;
          code: string;
          is_default: boolean;
          name: string;
          role: string;
          status: string;
        }[];
      };
      wh_order_detail: { Args: { p_ref: string }; Returns: Json };
      wh_order_label_state: { Args: { p_order: string }; Returns: string };
      wh_order_maybe_ship: { Args: { p_order: string }; Returns: boolean };
      wh_order_row: {
        Args: {
          o: Omit<
            Database["public"]["Tables"]["wh_orders"]["Row"],
            Database["public"]["Tables"]["wh_orders"]["ComputedFields"]
          >;
        };
        Returns: Json;
      };
      wh_orders_board: {
        Args: { p_q?: string; p_source?: string; p_status?: string; p_warehouse?: string };
        Returns: Json;
      };
      wh_pack_board: { Args: { p_warehouse?: string }; Returns: Json };
      wh_pack_close: { Args: { p_battery_mark?: boolean; p_order: string }; Returns: Json };
      wh_pack_extras: { Args: { p_order: string }; Returns: Json };
      wh_pack_scan: { Args: { p_code: string; p_order: string }; Returns: Json };
      wh_pack_set_box: { Args: { p_box: string; p_order: string }; Returns: Json };
      wh_pack_use_material: {
        Args: { p_material: string; p_order: string; p_parcel: string; p_qty: number };
        Returns: Json;
      };
      wh_pack_void_material: { Args: { p_reason: string; p_usage: string }; Returns: undefined };
      wh_pack_weigh: { Args: { p_grams: number; p_order: string }; Returns: Json };
      wh_pack_weigh_on: {
        Args: { p_bench: string; p_grams: number; p_order: string };
        Returns: Json;
      };
      wh_parcel_add: { Args: { p_order: string }; Returns: Json };
      wh_parcel_add_evidence: {
        Args: { p_kind: string; p_parcel: string; p_path: string };
        Returns: Json;
      };
      wh_parcel_close: { Args: { p_battery_mark?: boolean; p_parcel: string }; Returns: Json };
      wh_parcel_label_board: { Args: { p_warehouse?: string }; Returns: Json };
      wh_parcel_open_check: {
        Args: { p_parcel: string };
        Returns: {
          battery_mark: boolean;
          bench_id: string | null;
          box_id: string | null;
          closed_at: string | null;
          closed_by: string | null;
          created_at: string;
          created_by: string | null;
          expected_weight_g: number | null;
          id: string;
          measured_weight_g: number | null;
          order_id: string;
          override_at: string | null;
          override_attempts: number;
          override_by: string | null;
          override_locked_at: string | null;
          override_reason: string | null;
          override_weight_g: number | null;
          seq: number;
          source: string;
          status: string;
          tolerance_g: number | null;
          updated_at: string;
          warehouse_code: string;
          weighed_by: string | null;
        };
        SetofOptions: {
          from: "*";
          to: "wh_parcels";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      wh_parcel_order_check: {
        Args: { p_order: string };
        Returns: {
          allocated_at: string | null;
          battery_mark: boolean;
          box_id: string | null;
          cancel_reason: string | null;
          cancelled_at: string | null;
          code: string;
          created_at: string;
          created_by: string | null;
          dg_kinds: string[];
          exception_reason: string | null;
          expected_weight_g: number | null;
          external_ref: string | null;
          has_dangerous_goods: boolean;
          id: string;
          measured_weight_g: number | null;
          org_id: string | null;
          override_at: string | null;
          override_attempts: number;
          override_by: string | null;
          override_locked_at: string | null;
          override_reason: string | null;
          override_weight_g: number | null;
          packed_at: string | null;
          packed_by: string | null;
          picked_at: string | null;
          ship_address: NonNullable<Json>;
          ship_country: string;
          ship_name: string;
          ship_phone: string | null;
          shipped_at: string | null;
          source: string;
          status: string;
          store_order_id: string | null;
          tolerance_g: number | null;
          tracking_token: string | null;
          updated_at: string;
          warehouse_code: string;
          weighed_bench_id: string | null;
          weighed_by: string | null;
        };
        SetofOptions: {
          from: "*";
          to: "wh_orders";
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      wh_parcel_override: {
        Args: { p_parcel: string; p_pin: string; p_reason: string; p_supervisor: string };
        Returns: Json;
      };
      wh_parcel_recalc: { Args: { p_parcel: string }; Returns: undefined };
      wh_parcel_remove: { Args: { p_parcel: string }; Returns: undefined };
      wh_parcel_reopen: { Args: { p_parcel: string; p_reason: string }; Returns: undefined };
      wh_parcel_scan: { Args: { p_code: string; p_parcel: string }; Returns: Json };
      wh_parcel_set_box: { Args: { p_box: string; p_parcel: string }; Returns: Json };
      wh_parcel_unlock_override: {
        Args: { p_parcel: string; p_reason: string };
        Returns: undefined;
      };
      wh_parcel_unscan: { Args: { p_line: string; p_parcel: string }; Returns: Json };
      wh_parcel_weigh: {
        Args: { p_bench: string; p_grams: number; p_parcel: string };
        Returns: Json;
      };
      wh_parcels_close_order: { Args: { p_order: string }; Returns: Json };
      wh_pick_board: { Args: { p_warehouse?: string }; Returns: Json };
      wh_pick_scan: {
        Args: { p_bin: string; p_code: string; p_order: string; p_qty?: number };
        Returns: Json;
      };
      wh_portal_inventory: { Args: { p_org: string }; Returns: Json };
      wh_portal_invoices: { Args: { p_org: string }; Returns: Json };
      wh_portal_proof: { Args: { p_code: string }; Returns: Json };
      wh_portal_returns: { Args: { p_org: string }; Returns: Json };
      wh_portal_support: { Args: { p_org: string }; Returns: Json };
      wh_post_inbound: {
        Args: { p_item: string; p_qty: number; p_reason: string; p_warehouse: string };
        Returns: string;
      };
      wh_post_movement: {
        Args: {
          p_item: string;
          p_kind: string;
          p_qty: number;
          p_reason: string;
          p_warehouse: string;
        };
        Returns: string;
      };
      wh_post_order_movement: {
        Args: {
          p_item: string;
          p_kind: string;
          p_order: string;
          p_qty: number;
          p_reason: string;
          p_warehouse: string;
        };
        Returns: string;
      };
      wh_product_photo_can_read: { Args: { p_name: string }; Returns: boolean };
      wh_product_photo_can_upload: { Args: { p_name: string }; Returns: boolean };
      wh_product_type_matches: { Args: { p_dg: string[]; p_type: string }; Returns: boolean };
      wh_propose_carrier_rules: {
        Args: { p_fallback: string; p_note?: string; p_rules: Json; p_warehouse: string };
        Returns: Json;
      };
      wh_propose_rates: {
        Args: {
          p_min_monthly: number;
          p_note: string;
          p_pick_extra: number;
          p_pick_first: number;
          p_plan: string;
          p_receiving: number;
          p_returns: number;
          p_storage_cbm: number;
          p_storage_pallet: number;
          p_warehouse: string;
        };
        Returns: string;
      };
      wh_public_tracking: { Args: { p_token: string }; Returns: Json };
      wh_putaway: {
        Args: { p_bin: string; p_lot: string; p_pallet?: string; p_qty: number };
        Returns: Json;
      };
      wh_putaway_board: { Args: { p_warehouse?: string }; Returns: Json };
      wh_rate_at: {
        Args: { p_at: string; p_plan: string; p_warehouse: string };
        Returns: {
          approved_by: string | null;
          created_at: string;
          effective_from: string | null;
          id: string;
          min_monthly_cents: number | null;
          note: string | null;
          pick_pack_extra_cents: number | null;
          pick_pack_first_cents: number | null;
          plan_code: string;
          proposed_by: string;
          receiving_per_carton_cents: number | null;
          reject_reason: string | null;
          returns_per_item_cents: number | null;
          status: string;
          storage_per_cbm_month_cents: number | null;
          storage_per_pallet_month_cents: number | null;
          version: number;
          warehouse_code: string | null;
        }[];
        SetofOptions: {
          from: "*";
          to: "wh_rate_versions";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      wh_receive_transfer: { Args: { p_id: string }; Returns: Json };
      wh_refresh_dg: { Args: { p_order: string }; Returns: undefined };
      wh_release_store_order_reserve: {
        Args: {
          p_item: string;
          p_qty: number;
          p_reason: string;
          p_store_order: string;
          p_warehouse: string;
        };
        Returns: undefined;
      };
      wh_report: {
        Args: { p_from: string; p_org?: string; p_to: string; p_warehouse?: string };
        Returns: Json;
      };
      wh_report_short: {
        Args: { p_line: string; p_order: string; p_reason: string };
        Returns: undefined;
      };
      wh_resolve_exception: {
        Args: { p_action: string; p_order: string; p_reason: string };
        Returns: Json;
      };
      wh_restore_staff: { Args: { p_user: string; p_warehouse: string }; Returns: undefined };
      wh_retention_due: {
        Args: { p_limit?: number };
        Returns: {
          bucket: string;
          id: string;
          kind: string;
          path: string;
        }[];
      };
      wh_retention_mark: { Args: { p_items: Json }; Returns: Json };
      wh_retention_summary: { Args: { p_warehouse?: string }; Returns: Json };
      wh_retry_allocation: { Args: { p_order: string }; Returns: Json };
      wh_return_add_photo: { Args: { p_path: string; p_return: string }; Returns: undefined };
      wh_return_apply_default: { Args: { p_return: string }; Returns: Json };
      wh_return_complete: { Args: { p_note?: string; p_return: string }; Returns: Json };
      wh_return_decide: {
        Args: { p_decision: string; p_return: string; p_ship?: Json };
        Returns: Json;
      };
      wh_return_inspect: {
        Args: { p_lines: Json; p_note: string; p_return: string };
        Returns: Json;
      };
      wh_return_json: {
        Args: {
          p_staff: boolean;
          r: Omit<
            Database["public"]["Tables"]["wh_returns"]["Row"],
            Database["public"]["Tables"]["wh_returns"]["ComputedFields"]
          >;
        };
        Returns: Json;
      };
      wh_return_photo_can_read: { Args: { p_name: string }; Returns: boolean };
      wh_return_photo_can_upload: { Args: { p_name: string }; Returns: boolean };
      wh_return_rate: { Args: { p_org: string; p_warehouse: string }; Returns: number };
      wh_return_register: {
        Args: {
          p_carrier_ref: string;
          p_lines: Json;
          p_order_code: string;
          p_org: string;
          p_reason: string;
          p_warehouse: string;
        };
        Returns: Json;
      };
      wh_returns_board: { Args: { p_status?: string; p_warehouse?: string }; Returns: Json };
      wh_review_application: {
        Args: {
          p_dangerous_goods: boolean;
          p_documents: boolean;
          p_id: string;
          p_plan: string;
          p_terms_sent: boolean;
        };
        Returns: undefined;
      };
      wh_role: { Args: { p_warehouse: string }; Returns: string };
      wh_save_bench: {
        Args: {
          p_active?: boolean;
          p_check_every_hours: number;
          p_check_tolerance_g: number;
          p_code: string;
          p_id: string;
          p_max_g: number;
          p_name: string;
          p_warehouse: string;
        };
        Returns: string;
      };
      wh_save_box: {
        Args: {
          p_active?: boolean;
          p_code: string;
          p_height_mm: number;
          p_id: string;
          p_length_mm: number;
          p_name: string;
          p_tare_g: number;
          p_warehouse: string;
          p_width_mm: number;
        };
        Returns: string;
      };
      wh_save_carrier_account: {
        Args: {
          p_active?: boolean;
          p_carrier: string;
          p_credential_env: string;
          p_id: string;
          p_mode: string;
          p_name: string;
          p_warehouse: string;
        };
        Returns: string;
      };
      wh_save_carrier_service: {
        Args: {
          p_accepts_battery: boolean;
          p_accepts_liquid: boolean;
          p_accepts_magnet?: boolean;
          p_account: string;
          p_active?: boolean;
          p_code: string;
          p_id: string;
          p_level: string;
          p_max_weight_g: number;
          p_name: string;
        };
        Returns: string;
      };
      wh_save_client_sku: {
        Args: {
          p_barcode: string;
          p_has_battery: boolean;
          p_has_liquid: boolean;
          p_id: string;
          p_name: string;
          p_org: string;
          p_sku: string;
          p_weight_g: number;
        };
        Returns: string;
      };
      wh_save_location: {
        Args: {
          p_address: string;
          p_city: string;
          p_code: string;
          p_email: string;
          p_hours: string;
          p_name: string;
          p_phone: string;
          p_province: string;
          p_timezone?: string;
        };
        Returns: string;
      };
      wh_save_material: {
        Args: {
          p_active?: boolean;
          p_auto_dg_mark?: boolean;
          p_box: string;
          p_code: string;
          p_id: string;
          p_kind: string;
          p_low_stock_at: number;
          p_name: string;
          p_unit: string;
          p_warehouse: string;
        };
        Returns: string;
      };
      wh_save_service_settings: {
        Args: {
          p_dock_to_shelf_hours: number;
          p_handoff_hours: number;
          p_return_photo_days: number;
          p_warehouse: string;
        };
        Returns: undefined;
      };
      wh_save_settings: {
        Args: {
          p_retention_days: number;
          p_tolerance_g: number;
          p_tolerance_pct: number;
          p_warehouse: string;
        };
        Returns: undefined;
      };
      wh_scale_board: { Args: { p_warehouse?: string }; Returns: Json };
      wh_scale_check: {
        Args: { p_bench: string; p_note?: string; p_reading_g: number; p_reference_g: number };
        Returns: Json;
      };
      wh_scan_reject: {
        Args: {
          p_code: string;
          p_line: string;
          p_message: string;
          p_order: string;
          p_qty: number;
          p_result: string;
          p_station: string;
          p_warehouse: string;
        };
        Returns: Json;
      };
      wh_sees: { Args: { p_warehouse: string }; Returns: boolean };
      wh_service_problem: {
        Args: { p_dg: string[]; p_service: string; p_weight_g: number };
        Returns: string;
      };
      wh_set_bin_status: {
        Args: { p_bin: string; p_reason?: string; p_status: string };
        Returns: undefined;
      };
      wh_set_client_sku_status: { Args: { p_id: string; p_status: string }; Returns: undefined };
      wh_set_default: { Args: { p_code: string }; Returns: undefined };
      wh_set_location_status: {
        Args: { p_code: string; p_reason?: string; p_status: string };
        Returns: undefined;
      };
      wh_set_material_charge: { Args: { p_cents: number; p_material: string }; Returns: undefined };
      wh_set_my_pin: { Args: { p_pin: string }; Returns: undefined };
      wh_set_sku_image: { Args: { p_path: string; p_sku: string }; Returns: undefined };
      wh_set_staff_role: {
        Args: { p_role: string; p_user: string; p_warehouse: string };
        Returns: undefined;
      };
      wh_settings_for: {
        Args: { p_warehouse: string };
        Returns: {
          retention_days: number;
          tolerance_g: number;
          tolerance_pct: number;
        }[];
      };
      wh_slot_advance: { Args: { p_slot: string; p_to: string }; Returns: undefined };
      wh_slot_set_asn: { Args: { p_asn: string; p_slot: string }; Returns: undefined };
      wh_start_pick: { Args: { p_order: string }; Returns: undefined };
      wh_submit_application: {
        Args: {
          p_channels: string[];
          p_company: string;
          p_contact_name: string;
          p_country: string;
          p_email: string;
          p_has_batteries: boolean;
          p_has_liquids: boolean;
          p_orders_band: string;
          p_phone: string;
          p_preferred_warehouse: string;
          p_sells: string;
          p_stock_route: string;
        };
        Returns: Json;
      };
      wh_suspend_staff: {
        Args: { p_reason: string; p_user: string; p_warehouse: string };
        Returns: undefined;
      };
      wh_take_from_bin: {
        Args: { p_bin: string; p_item: string; p_lot: string; p_qty: number };
        Returns: Json;
      };
      wh_ticket_context: { Args: { p_ticket: string }; Returns: Json };
      wh_tracking_add: {
        Args: {
          p_description: string;
          p_location: string;
          p_occurred_at?: string;
          p_pallet: string;
          p_shipment: string;
          p_status: string;
        };
        Returns: Json;
      };
      wh_tracking_apply: {
        Args: {
          p_description: string;
          p_location: string;
          p_occurred_at: string;
          p_pallet: string;
          p_provider_event: string;
          p_shipment: string;
          p_source: string;
          p_status: string;
        };
        Returns: string;
      };
      wh_tracking_poll_targets: {
        Args: { p_limit?: number };
        Returns: {
          carrier: string;
          credential_env: string;
          last_event_at: string;
          shipment_id: string;
          tracking_no: string;
        }[];
      };
      wh_tracking_record_carrier: {
        Args: {
          p_carrier: string;
          p_description: string;
          p_location: string;
          p_occurred_at: string;
          p_provider_event: string;
          p_status: string;
          p_tracking_no: string;
        };
        Returns: boolean;
      };
      wh_tracking_sandbox_next: { Args: { p_shipment: string }; Returns: Json };
      wh_transfers_board: { Args: { p_warehouse?: string }; Returns: Json };
      wh_unlock_override: { Args: { p_order: string; p_reason: string }; Returns: undefined };
      wh_use_pack_materials: {
        Args: { p_box: string; p_mark: boolean; p_order: string; p_parcel: string };
        Returns: undefined;
      };
      wh_user_can: {
        Args: { p_action: string; p_user: string; p_warehouse: string };
        Returns: boolean;
      };
      wh_validate_client_orders: { Args: { p_orders: Json; p_org: string }; Returns: Json };
      wh_weight_override: {
        Args: { p_order: string; p_pin: string; p_reason: string; p_supervisor: string };
        Returns: Json;
      };
      wh_weight_tolerance: {
        Args: { p_expected: number; p_tol_g: number; p_tol_pct: number };
        Returns: number;
      };
      wipe_demo_data: { Args: { p_confirm: string; p_operator?: string }; Returns: Json };
      withdraw_from_moderation: { Args: { p_product: string; p_reason: string }; Returns: string };
      withdraw_pledge: { Args: { p_pledge: string }; Returns: undefined };
      write_audit: {
        Args: { p_action: string; p_details?: Json; p_entity: string; p_entity_id: string };
        Returns: undefined;
      };
    };
    Enums: {
      approval_status: "requested" | "approved" | "rejected" | "executed";
      assistant_author: "bot" | "customer" | "staff" | "system";
      campaign_status: "draft" | "in_review" | "active" | "paused" | "ended" | "rejected";
      certificate_status: "uploaded" | "verified" | "expiring" | "expired" | "rejected";
      content_status: "draft" | "in_review" | "scheduled" | "published" | "superseded";
      currency_switch_status: "draft" | "pending_approval" | "scheduled" | "applied" | "cancelled";
      escalation_reason:
        | "customer_request"
        | "sensitive_topic"
        | "low_confidence"
        | "negative_sentiment"
        | "needs_approval"
        | "vip"
        | "after_hours"
        | "timeout"
        | "staff_take_over";
      kyc_status: "not_started" | "submitted" | "in_review" | "verified" | "rejected" | "more_info";
      order_status:
        | "pi_issued"
        | "deposit_pending"
        | "deposit_paid"
        | "confirmed"
        | "in_production"
        | "qc"
        | "balance_pending"
        | "balance_paid"
        | "ready_to_ship"
        | "shipped"
        | "delivered"
        | "closed"
        | "cancelled"
        | "disputed";
      payment_status: "initiated" | "pending" | "matched" | "confirmed" | "failed" | "refunded";
      payout_status: "scheduled" | "approved" | "sent" | "settled" | "failed";
      pledge_status:
        | "pending"
        | "paid"
        | "confirmed"
        | "shipped"
        | "delivered"
        | "withdrawn"
        | "defaulted";
      pool_status:
        | "open"
        | "locked"
        | "confirmed"
        | "shipped"
        | "completed"
        | "expired"
        | "cancelled";
      product_status:
        | "draft"
        | "submitted"
        | "in_review"
        | "live"
        | "rejected"
        | "paused"
        | "archived";
      quote_status:
        | "draft"
        | "sent"
        | "viewed"
        | "approved"
        | "rejected"
        | "expired"
        | "superseded";
      restore_status:
        | "draft"
        | "verifying"
        | "verified"
        | "pending_approval"
        | "approved"
        | "running"
        | "completed"
        | "failed"
        | "cancelled";
      rfq_status:
        | "draft"
        | "submitted"
        | "assigned"
        | "quoting"
        | "quoted"
        | "accepted"
        | "expired"
        | "cancelled";
      saved_view_scope: "personal" | "shared";
      service_request_status:
        | "requested"
        | "paid"
        | "accepted"
        | "in_progress"
        | "report_ready"
        | "completed"
        | "rejected"
        | "refunded";
      shipment_status:
        | "draft"
        | "priced"
        | "created"
        | "label_ready"
        | "picked_up"
        | "in_transit"
        | "out_for_delivery"
        | "delivered"
        | "exception"
        | "returned";
      shop_cart_kind: "sample" | "stock" | "pool" | "brand" | "service";
      staff_approval_status: "waiting" | "approved" | "rejected";
      ticket_status:
        | "new"
        | "open"
        | "waiting_customer"
        | "waiting_internal"
        | "resolved"
        | "closed"
        | "reopened";
      topup_status: "initiated" | "pending" | "credited" | "failed";
      withdrawal_status: "requested" | "approved" | "sent" | "completed" | "rejected";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {
      approval_status: ["requested", "approved", "rejected", "executed"],
      assistant_author: ["bot", "customer", "staff", "system"],
      campaign_status: ["draft", "in_review", "active", "paused", "ended", "rejected"],
      certificate_status: ["uploaded", "verified", "expiring", "expired", "rejected"],
      content_status: ["draft", "in_review", "scheduled", "published", "superseded"],
      currency_switch_status: ["draft", "pending_approval", "scheduled", "applied", "cancelled"],
      escalation_reason: [
        "customer_request",
        "sensitive_topic",
        "low_confidence",
        "negative_sentiment",
        "needs_approval",
        "vip",
        "after_hours",
        "timeout",
        "staff_take_over",
      ],
      kyc_status: ["not_started", "submitted", "in_review", "verified", "rejected", "more_info"],
      order_status: [
        "pi_issued",
        "deposit_pending",
        "deposit_paid",
        "confirmed",
        "in_production",
        "qc",
        "balance_pending",
        "balance_paid",
        "ready_to_ship",
        "shipped",
        "delivered",
        "closed",
        "cancelled",
        "disputed",
      ],
      payment_status: ["initiated", "pending", "matched", "confirmed", "failed", "refunded"],
      payout_status: ["scheduled", "approved", "sent", "settled", "failed"],
      pledge_status: [
        "pending",
        "paid",
        "confirmed",
        "shipped",
        "delivered",
        "withdrawn",
        "defaulted",
      ],
      pool_status: ["open", "locked", "confirmed", "shipped", "completed", "expired", "cancelled"],
      product_status: ["draft", "submitted", "in_review", "live", "rejected", "paused", "archived"],
      quote_status: ["draft", "sent", "viewed", "approved", "rejected", "expired", "superseded"],
      restore_status: [
        "draft",
        "verifying",
        "verified",
        "pending_approval",
        "approved",
        "running",
        "completed",
        "failed",
        "cancelled",
      ],
      rfq_status: [
        "draft",
        "submitted",
        "assigned",
        "quoting",
        "quoted",
        "accepted",
        "expired",
        "cancelled",
      ],
      saved_view_scope: ["personal", "shared"],
      service_request_status: [
        "requested",
        "paid",
        "accepted",
        "in_progress",
        "report_ready",
        "completed",
        "rejected",
        "refunded",
      ],
      shipment_status: [
        "draft",
        "priced",
        "created",
        "label_ready",
        "picked_up",
        "in_transit",
        "out_for_delivery",
        "delivered",
        "exception",
        "returned",
      ],
      shop_cart_kind: ["sample", "stock", "pool", "brand", "service"],
      staff_approval_status: ["waiting", "approved", "rejected"],
      ticket_status: [
        "new",
        "open",
        "waiting_customer",
        "waiting_internal",
        "resolved",
        "closed",
        "reopened",
      ],
      topup_status: ["initiated", "pending", "credited", "failed"],
      withdrawal_status: ["requested", "approved", "sent", "completed", "rejected"],
    },
  },
} as const;
