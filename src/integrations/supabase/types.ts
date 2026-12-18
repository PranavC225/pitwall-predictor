export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.2"
  }
  public: {
    Tables: {
      circuits: {
        Row: {
          country: string
          downforce_demand: number
          grip_demand: number
          id: string
          laps: number
          length_km: number
          location: string
          name: string
          outline_points: string
          overtaking: number
          power_demand: number
          rain_prob_base: number
          slug: string
          turns: number
        }
        ComputedFields: never
        Insert: {
          country: string
          downforce_demand?: number
          grip_demand?: number
          id?: string
          laps: number
          length_km: number
          location: string
          name: string
          outline_points: string
          overtaking?: number
          power_demand?: number
          rain_prob_base?: number
          slug: string
          turns: number
        }
        Update: {
          country?: string
          downforce_demand?: number
          grip_demand?: number
          id?: string
          laps?: number
          length_km?: number
          location?: string
          name?: string
          outline_points?: string
          overtaking?: number
          power_demand?: number
          rain_prob_base?: number
          slug?: string
          turns?: number
        }
        Relationships: []
      }
      drivers: {
        Row: {
          code: string
          driver_skill: number
          experience: number
          id: string
          is_reserve: boolean
          last_season_position: number | null
          name: string
          number: number
          team_id: string
          wet_skill: number
        }
        ComputedFields: never
        Insert: {
          code: string
          driver_skill?: number
          experience?: number
          id?: string
          is_reserve?: boolean
          last_season_position?: number | null
          name: string
          number: number
          team_id: string
          wet_skill?: number
        }
        Update: {
          code?: string
          driver_skill?: number
          experience?: number
          id?: string
          is_reserve?: boolean
          last_season_position?: number | null
          name?: string
          number?: number
          team_id?: string
          wet_skill?: number
        }
        Relationships: [
          {
            foreignKeyName: "drivers_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
        ]
      }
      news_events: {
        Row: {
          confidence: number
          direction: string | null
          driver_id: string | null
          factor: string
          headline: string
          id: string
          impact: number
          is_sample: boolean
          published_at: string
          race_id: string | null
          size: string
          source_name: string | null
          source_url: string | null
          stage: string
          summary: string
          team_id: string | null
          type: string
        }
        ComputedFields: never
        Insert: {
          confidence?: number
          direction?: string | null
          driver_id?: string | null
          factor: string
          headline: string
          id?: string
          impact?: number
          is_sample?: boolean
          published_at?: string
          race_id?: string | null
          size?: string
          source_name?: string | null
          source_url?: string | null
          stage?: string
          summary?: string
          team_id?: string | null
          type?: string
        }
        Update: {
          confidence?: number
          direction?: string | null
          driver_id?: string | null
          factor?: string
          headline?: string
          id?: string
          impact?: number
          is_sample?: boolean
          published_at?: string
          race_id?: string | null
          size?: string
          source_name?: string | null
          source_url?: string | null
          stage?: string
          summary?: string
          team_id?: string | null
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "news_events_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "news_events_race_id_fkey"
            columns: ["race_id"]
            isOneToOne: false
            referencedRelation: "races"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "news_events_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
        ]
      }
      odds: {
        Row: {
          bookmaker: string
          captured_at: string
          driver_id: string
          id: string
          is_sample: boolean
          p_podium: number
          p_win: number
          race_id: string
        }
        ComputedFields: never
        Insert: {
          bookmaker?: string
          captured_at?: string
          driver_id: string
          id?: string
          is_sample?: boolean
          p_podium: number
          p_win: number
          race_id: string
        }
        Update: {
          bookmaker?: string
          captured_at?: string
          driver_id?: string
          id?: string
          is_sample?: boolean
          p_podium?: number
          p_win?: number
          race_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "odds_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "odds_race_id_fkey"
            columns: ["race_id"]
            isOneToOne: false
            referencedRelation: "races"
            referencedColumns: ["id"]
          },
        ]
      }
      prediction_factors: {
        Row: {
          contribution: number
          factor: string
          field_mean: number | null
          id: string
          prediction_id: string
          raw_value: number | null
          value: number
          weight: number
        }
        ComputedFields: never
        Insert: {
          contribution: number
          factor: string
          field_mean?: number | null
          id?: string
          prediction_id: string
          raw_value?: number | null
          value: number
          weight: number
        }
        Update: {
          contribution?: number
          factor?: string
          field_mean?: number | null
          id?: string
          prediction_id?: string
          raw_value?: number | null
          value?: number
          weight?: number
        }
        Relationships: [
          {
            foreignKeyName: "prediction_factors_prediction_id_fkey"
            columns: ["prediction_id"]
            isOneToOne: false
            referencedRelation: "predictions"
            referencedColumns: ["id"]
          },
        ]
      }
      predictions: {
        Row: {
          created_at: string
          driver_id: string
          generated_at: string | null
          id: string
          model_version: string
          p_podium: number
          p_win: number
          race_id: string
          stage: string
          variant: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          driver_id: string
          generated_at?: string | null
          id?: string
          model_version: string
          p_podium: number
          p_win: number
          race_id: string
          stage: string
          variant?: string
        }
        Update: {
          created_at?: string
          driver_id?: string
          generated_at?: string | null
          id?: string
          model_version?: string
          p_podium?: number
          p_win?: number
          race_id?: string
          stage?: string
          variant?: string
        }
        Relationships: [
          {
            foreignKeyName: "predictions_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "predictions_race_id_fkey"
            columns: ["race_id"]
            isOneToOne: false
            referencedRelation: "races"
            referencedColumns: ["id"]
          },
        ]
      }
      races: {
        Row: {
          circuit_id: string
          id: string
          is_sprint: boolean
          name: string
          news_fetched_at: string | null
          race_date: string
          round: number
          season: number
          start_date: string
        }
        ComputedFields: never
        Insert: {
          circuit_id: string
          id?: string
          is_sprint?: boolean
          name: string
          news_fetched_at?: string | null
          race_date: string
          round: number
          season?: number
          start_date: string
        }
        Update: {
          circuit_id?: string
          id?: string
          is_sprint?: boolean
          name?: string
          news_fetched_at?: string | null
          race_date?: string
          round?: number
          season?: number
          start_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "races_circuit_id_fkey"
            columns: ["circuit_id"]
            isOneToOne: false
            referencedRelation: "circuits"
            referencedColumns: ["id"]
          },
        ]
      }
      results: {
        Row: {
          driver_id: string
          finish_position: number | null
          grid_position: number | null
          id: string
          is_sample: boolean
          points: number
          race_id: string
          status: string
        }
        ComputedFields: never
        Insert: {
          driver_id: string
          finish_position?: number | null
          grid_position?: number | null
          id?: string
          is_sample?: boolean
          points?: number
          race_id: string
          status?: string
        }
        Update: {
          driver_id?: string
          finish_position?: number | null
          grid_position?: number | null
          id?: string
          is_sample?: boolean
          points?: number
          race_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "results_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "results_race_id_fkey"
            columns: ["race_id"]
            isOneToOne: false
            referencedRelation: "races"
            referencedColumns: ["id"]
          },
        ]
      }
      scores: {
        Row: {
          brier_podium: number
          brier_win: number
          computed_at: string
          id: string
          log_loss_win: number | null
          n_drivers: number
          race_id: string
          source: string
          stage: string
        }
        ComputedFields: never
        Insert: {
          brier_podium: number
          brier_win: number
          computed_at?: string
          id?: string
          log_loss_win?: number | null
          n_drivers: number
          race_id: string
          source: string
          stage?: string
        }
        Update: {
          brier_podium?: number
          brier_win?: number
          computed_at?: string
          id?: string
          log_loss_win?: number | null
          n_drivers?: number
          race_id?: string
          source?: string
          stage?: string
        }
        Relationships: [
          {
            foreignKeyName: "scores_race_id_fkey"
            columns: ["race_id"]
            isOneToOne: false
            referencedRelation: "races"
            referencedColumns: ["id"]
          },
        ]
      }
      sprint_results: {
        Row: {
          driver_id: string
          finish_position: number | null
          grid_position: number | null
          id: string
          is_sample: boolean
          points: number
          race_id: string
          status: string
        }
        ComputedFields: never
        Insert: {
          driver_id: string
          finish_position?: number | null
          grid_position?: number | null
          id?: string
          is_sample?: boolean
          points?: number
          race_id: string
          status?: string
        }
        Update: {
          driver_id?: string
          finish_position?: number | null
          grid_position?: number | null
          id?: string
          is_sample?: boolean
          points?: number
          race_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "sprint_results_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sprint_results_race_id_fkey"
            columns: ["race_id"]
            isOneToOne: false
            referencedRelation: "races"
            referencedColumns: ["id"]
          },
        ]
      }
      teams: {
        Row: {
          color: string
          downforce: number
          grip: number
          id: string
          name: string
          power: number
          short_name: string
          sort_order: number
          team_pace: number
        }
        ComputedFields: never
        Insert: {
          color?: string
          downforce?: number
          grip?: number
          id?: string
          name: string
          power?: number
          short_name: string
          sort_order?: number
          team_pace?: number
        }
        Update: {
          color?: string
          downforce?: number
          grip?: number
          id?: string
          name?: string
          power?: number
          short_name?: string
          sort_order?: number
          team_pace?: number
        }
        Relationships: []
      }
      weather: {
        Row: {
          air_temp_c: number
          humidity: number
          id: string
          is_sample: boolean
          race_id: string
          rain_prob: number
          session: string
          track_temp_c: number
          updated_at: string
          wind_kph: number
        }
        ComputedFields: never
        Insert: {
          air_temp_c: number
          humidity?: number
          id?: string
          is_sample?: boolean
          race_id: string
          rain_prob?: number
          session: string
          track_temp_c: number
          updated_at?: string
          wind_kph?: number
        }
        Update: {
          air_temp_c?: number
          humidity?: number
          id?: string
          is_sample?: boolean
          race_id?: string
          rain_prob?: number
          session?: string
          track_temp_c?: number
          updated_at?: string
          wind_kph?: number
        }
        Relationships: [
          {
            foreignKeyName: "weather_race_id_fkey"
            columns: ["race_id"]
            isOneToOne: false
            referencedRelation: "races"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      race_favourites: {
        Row: {
          driver_id: string | null
          model_version: string | null
          p_podium: number | null
          p_win: number | null
          race_id: string | null
          stage: string | null
        }
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "predictions_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "predictions_race_id_fkey"
            columns: ["race_id"]
            isOneToOne: false
            referencedRelation: "races"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      ingest_predictions: {
        Args: {
          p_drivers: Json
          p_generated_at: string
          p_model_version: string
          p_race_id: string
          p_reserves?: Json
          p_stage: string
        }
        Returns: Json
      }
      ingest_results: {
        Args: {
          p_race: Json
          p_race_id: string
          p_reserves: Json
          p_sprint: Json
        }
        Returns: Json
      }
      replace_race_predictions: {
        Args: {
          p_factors: Json
          p_predictions: Json
          p_race_id: string
          p_scores: Json
        }
        Returns: Json
      }
      store_reserves: { Args: { p_reserves: Json }; Returns: number }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
